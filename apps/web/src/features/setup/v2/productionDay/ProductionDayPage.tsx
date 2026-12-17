import {
  addLabelDays,
  type CalendarRuleRecord,
  type ProductionCalendarResponse,
} from '@qtech-ems/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { permissionReason, useAuth } from '@/app/auth';
import { Button, Field, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useProductionCalendar } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import '../tariff/setupCard.css';
import { useCalendarMutations } from './useProductionDay';
import {
  DAY_MINUTES,
  checkRuleForm,
  formShifts,
  shiftsText,
  toRuleForm,
  type ChangeContext,
  type RuleForm,
} from './shiftForm';

const dateLabel = (label: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${label}T00:00:00Z`));
const STATE_TEXT = { past: 'Earlier', current: 'In force now', future: 'Starts later' } as const;

function RuleFormView({
  initial,
  minFrom,
  ctx,
  submitLabel,
  onSave,
  onCancel,
}: {
  initial: RuleForm;
  minFrom: string;
  /** The calendar the change is checked against (the time check of the server, run here too). */
  ctx: ChangeContext;
  submitLabel: string;
  onSave: (f: RuleForm) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<RuleForm>(initial);
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // problems are shown after the first blur or the first save, not on every keystroke from the moment it opens
  const [show, setShow] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.querySelector<HTMLInputElement>('input:not([disabled])')?.focus();
  }, []);
  const check = checkRuleForm(form, minFrom, { ...ctx, now: Date.now() });
  const starts = formShifts(form);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setShow(true);
    if (!check.ok) return;
    setPending(true);
    onSave(form)
      .catch((err: unknown) => setMsg(errorText(err)))
      .finally(() => setPending(false));
  };
  const setShift = (i: number, k: 'name' | 'hours', value: string) =>
    setForm((f) => ({
      ...f,
      shifts: f.shifts.map((s, j) => (j === i ? { ...s, [k]: value } : s)),
    }));
  const err = (m: string | undefined) => (show ? m : undefined);
  return (
    <form
      onSubmit={submit}
      onBlurCapture={() => setShow(true)}
      noValidate
      aria-label="Production calendar change"
    >
      <div ref={top}>
        <div className="k2-grid">
          <Field
            label="Applies from (production day)"
            hint={`The first production day that uses this setup. Earlier days keep theirs. Earliest: ${minFrom}.`}
            error={err(check.from)}
          >
            <TextInput
              type="date"
              min={minFrom}
              value={form.from}
              onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))}
            />
          </Field>
          <Field
            label="Day starts at (site time)"
            hint="The production day runs from this time to the same time next day."
            error={err(check.dayStart)}
          >
            <TextInput
              type="time"
              step={900}
              value={form.dayStart}
              onChange={(e) => setForm((f) => ({ ...f, dayStart: e.target.value }))}
            />
          </Field>
        </div>
      </div>
      <h2 className="k2-h">Shifts</h2>
      <p className="k2-note">
        Shifts follow each other from the day start and must add up to 24 hours. A shift that runs
        past midnight belongs to the production day it started in.
      </p>
      {form.shifts.map((s, i) => (
        <div className="k2-row" key={i}>
          <Field
            label={`Shift ${i + 1} name`}
            error={err(s.name.trim() === '' ? check.shifts[i] : undefined)}
          >
            <TextInput
              value={s.name}
              maxLength={20}
              onChange={(e) => setShift(i, 'name', e.target.value)}
            />
          </Field>
          <Field
            label={`Shift ${i + 1} length (hours)`}
            error={err(s.name.trim() === '' ? undefined : check.shifts[i])}
          >
            <TextInput
              inputMode="decimal"
              value={s.hours}
              onChange={(e) => setShift(i, 'hours', e.target.value)}
            />
          </Field>
          <span className="k2-note">Starts {starts[i]?.start ?? '--:--'}</span>
          <Button
            size="sm"
            aria-label={`Remove shift ${i + 1}`}
            disabled={form.shifts.length <= 1}
            onClick={() => setForm((f) => ({ ...f, shifts: f.shifts.filter((_, j) => j !== i) }))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        disabled={form.shifts.length >= 12}
        onClick={() => setForm((f) => ({ ...f, shifts: [...f.shifts, { name: '', hours: '' }] }))}
      >
        Add shift
      </Button>
      <p className="k2-note" data-testid="shift-total">
        Shifts add up to {check.totalMinutes / 60} h of {DAY_MINUTES / 60} h.
      </p>
      {show && check.general.length > 0 && (
        <ul role="alert" className="k2-msg bad" data-testid="form-problem">
          {check.general.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {msg && (
        <p role="alert" className="k2-msg bad">
          {msg}
        </p>
      )}
      <div className="k2-actions">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving...' : submitLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function Calendar({ cal }: { cal: ProductionCalendarResponse }) {
  const { can } = useAuth();
  const admin = can('calendar.manage') && cal.editable;
  const reason = !cal.editable
    ? 'The production calendar cannot be changed on this database'
    : admin
      ? null
      : permissionReason('calendar.manage');
  const { add, edit, remove } = useCalendarMutations(cal.siteId);
  const [mode, setMode] = useState<'add' | { id: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const msgRef = useRef<HTMLParagraphElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  // focus follows the result: a saved change or a delete moves to its status line, which says what happened
  useEffect(() => {
    if (msg) msgRef.current?.focus();
  }, [msg]);
  useEffect(() => {
    if (confirm) confirmRef.current?.focus();
  }, [confirm]);
  const inForce = cal.rules.find((r) => r.state === 'current') ?? cal.rules[0]!;
  const minFrom = addLabelDays(cal.today.label, 1);
  const editing: CalendarRuleRecord | null =
    typeof mode === 'object' && mode ? (cal.rules.find((r) => r.id === mode.id) ?? null) : null;
  /** The calendar a change is checked against: the whole stored calendar and the rule being edited. */
  const ctxFor = (oldFrom?: string | null) => ({
    rules: cal.rules,
    oldFrom,
    timeZone: cal.timeZone,
    now: Date.now(),
  });
  const toInput = (f: RuleForm) => ({
    effectiveFrom: f.from,
    dayStart: f.dayStart,
    shifts: formShifts(f),
  });

  return (
    <section className="k2-card" aria-labelledby="k2-pd-rules-h">
      <h2 id="k2-pd-rules-h" className="k2-h" style={{ marginTop: 0 }}>
        Day start and shifts
      </h2>
      <p className="k2-note">
        A change starts on a date you pick and never changes the days before it, so saved reports
        keep their numbers. Times are in the site time zone ({cal.timeZone}).
      </p>
      <div
        className="k2-scroll"
        tabIndex={0}
        role="region"
        aria-label="Production calendar rules, scrolls sideways"
      >
        <table className="k2-tbl" aria-label="Production calendar rules">
          <thead>
            <tr>
              <th scope="col">Applies from</th>
              <th scope="col">Day starts</th>
              <th scope="col">Shifts</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {cal.rules.map((r, i) => (
              <tr key={r.id}>
                <td>
                  {r.effectiveFrom === null ? 'From the beginning' : dateLabel(r.effectiveFrom)}
                </td>
                <td>{r.dayStart}</td>
                <td>{shiftsText(r.shifts)}</td>
                <td>{STATE_TEXT[r.state]}</td>
                <td>
                  {r.state === 'future' && (
                    <>
                      <Button
                        size="sm"
                        aria-label={`Edit rule ${i + 1}`}
                        disabledReason={reason ?? undefined}
                        onClick={() => {
                          setMode({ id: r.id });
                          setMsg(null);
                        }}
                      >
                        Edit
                      </Button>{' '}
                      {confirm === r.id ? (
                        <>
                          <Button
                            ref={confirmRef}
                            size="sm"
                            variant="primary"
                            aria-label={`Confirm delete rule ${i + 1}`}
                            onClick={() =>
                              remove.mutate(r.id, {
                                onSuccess: () => {
                                  setConfirm(null);
                                  setMsg('Rule deleted.');
                                },
                                onError: (err) => setMsg(errorText(err)),
                              })
                            }
                          >
                            Yes, delete
                          </Button>{' '}
                          <Button size="sm" onClick={() => setConfirm(null)}>
                            Keep
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          aria-label={`Delete rule ${i + 1}`}
                          disabledReason={reason ?? undefined}
                          onClick={() => setConfirm(r.id)}
                        >
                          Delete
                        </Button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {msg && (
        <p ref={msgRef} tabIndex={-1} role="status" className="k2-msg ok">
          {msg}
        </p>
      )}
      {mode === null && (
        <div className="k2-actions">
          <Button
            variant="primary"
            aria-label="Change day start or shifts from a date"
            disabledReason={reason ?? undefined}
            onClick={() => {
              setMode('add');
              setMsg(null);
            }}
          >
            Change day start or shifts from a date
          </Button>
        </div>
      )}
      {mode === 'add' && (
        <RuleFormView
          key="add"
          initial={toRuleForm(inForce)}
          minFrom={minFrom}
          ctx={ctxFor()}
          submitLabel="Add change"
          onSave={(f) =>
            add.mutateAsync(toInput(f)).then(() => {
              setMsg('Change added.');
              setMode(null);
            })
          }
          onCancel={() => setMode(null)}
        />
      )}
      {editing && (
        <RuleFormView
          key={editing.id}
          initial={toRuleForm(editing, editing.effectiveFrom ?? '')}
          minFrom={minFrom}
          ctx={ctxFor(editing.effectiveFrom)}
          submitLabel="Save change"
          onSave={(f) =>
            edit.mutateAsync({ id: editing.id, ...toInput(f) }).then(() => {
              setMsg('Change saved.');
              setMode(null);
            })
          }
          onCancel={() => setMode(null)}
        />
      )}
    </section>
  );
}

/** Setup > Production day and shifts (F-1): the day start and the shifts of the site, effective-dated. */
export function ProductionDayPage() {
  const { siteId } = useActiveSite();
  const q = useProductionCalendar();
  return (
    <div className="k2-page">
      <section className="k2-card" aria-labelledby="k2-pd-h">
        <div className="k2-head">
          <h1 id="k2-pd-h" className="k2-title">
            Production day and shifts
          </h1>
        </div>
        <p className="k2-sub">
          &quot;Today&quot;, &quot;day&quot; and &quot;average per day&quot; mean the production
          day, not the calendar day
        </p>
        {!siteId && <p className="k2-note">Pick a site first.</p>}
        {siteId && q.isLoading && <Skeleton height={120} />}
        {q.isError && (
          <p role="alert" className="k2-msg bad">
            Could not load the production calendar.
          </p>
        )}
        {q.data && (
          <p className="k2-note" data-testid="pd-today">
            Today is the production day of {dateLabel(q.data.today.label)}, running since{' '}
            {q.data.today.dayStart}
            {q.data.today.shift ? `, shift ${q.data.today.shift} now` : ''}.
          </p>
        )}
      </section>
      {q.data && <Calendar cal={q.data} />}
    </div>
  );
}
