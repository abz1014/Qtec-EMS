import {
  addLabelDays,
  type CalendarRuleInput,
  type CalendarRuleRecord,
  type ProductionCalendarResponse,
  WEEKDAY_NAMES,
} from '@qtech-ems/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { permissionReason, useAuth } from '@/app/auth';
import { Button, Field, Select, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { ApiError } from '@/shared/api/client';
import { useProductionCalendar } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import '../tariff/setupCard.css';
import { useCalendarMutations, useWeekStartMutation } from './useProductionDay';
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

const wasOf = (r: CalendarRuleRecord) => ({
  effectiveFrom: r.effectiveFrom!,
  dayStart: r.dayStart,
  shifts: r.shifts,
});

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
  const formRef = useRef<HTMLFormElement>(null);
  const [failedSubmits, setFailedSubmits] = useState(0);
  // a refused save moves focus to the first field with a problem (or to the list of problems)
  useEffect(() => {
    if (failedSubmits === 0) return;
    const el =
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      formRef.current?.querySelector<HTMLElement>('[data-testid="form-problem"]');
    el?.focus();
  }, [failedSubmits]);
  useEffect(() => {
    top.current?.querySelector<HTMLInputElement>('input:not([disabled])')?.focus();
  }, []);
  const check = checkRuleForm(form, minFrom, { ...ctx, now: Date.now() });
  const starts = formShifts(form);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setShow(true);
    if (!check.ok) {
      setFailedSubmits((n) => n + 1);
      return;
    }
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
      ref={formRef}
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
            hint="A whole hour. The production day runs from this time to the same time next day."
            error={err(check.dayStart)}
          >
            <TextInput
              type="time"
              step={3600}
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
        <ul role="alert" tabIndex={-1} className="k2-msg bad" data-testid="form-problem">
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

/** The day the week starts on (owner answer C1): a site setting, saved on its own, not dated. */
function WeekStart({ cal }: { cal: ProductionCalendarResponse }) {
  const { can } = useAuth();
  const reason = can('calendar.manage') ? null : permissionReason('calendar.manage');
  const save = useWeekStartMutation(cal.siteId);
  const [day, setDay] = useState(cal.weekStartDay);
  useEffect(() => setDay(cal.weekStartDay), [cal.weekStartDay]);
  return (
    <section className="k2-card" aria-labelledby="k2-pd-week-h">
      <h2 id="k2-pd-week-h" className="k2-h" style={{ marginTop: 0 }}>
        Week start
      </h2>
      <p className="k2-note">
        &quot;This week&quot; on dashboards, trends, alarms and the audit log starts on this day, at
        the day start. The change applies at once, also to past weeks on screen. Reports still start
        the week on Monday.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(day);
        }}
      >
        <div className="k2-grid">
          <Field label="The week starts on">
            <Select
              value={String(day)}
              disabled={!!reason}
              onChange={(e) => {
                save.reset();
                setDay(Number(e.target.value));
              }}
            >
              {WEEKDAY_NAMES.map((name, i) => (
                <option key={name} value={i + 1}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {save.isError && (
          <p role="alert" className="k2-msg bad">
            {errorText(save.error)}
          </p>
        )}
        {save.isSuccess && (
          <p role="status" className="k2-msg ok">
            Week start saved.
          </p>
        )}
        <div className="k2-actions">
          <Button
            type="submit"
            disabled={save.isPending || day === cal.weekStartDay}
            disabledReason={reason ?? undefined}
          >
            Save week start
          </Button>
        </div>
      </form>
    </section>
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
  const [mode, setMode] = useState<
    'add' | { id: string; was: CalendarRuleInput['was']; n: number } | null
  >(null);
  // every press of Edit gives a new window, filled from what is stored then
  const presses = useRef(0);
  const [confirm, setConfirm] = useState<{ id: string; was: CalendarRuleInput['was'] } | null>(
    null,
  );
  const [gone, setGone] = useState(false);
  const goneRef = useRef<HTMLParagraphElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const problemRef = useRef<HTMLParagraphElement>(null);
  // after a cancel or a keep, focus goes back to the button that opened it
  const [back, setBack] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!back) return;
    sectionRef.current?.querySelector<HTMLElement>(`[data-focus-key="${back}"]`)?.focus();
    setBack(null);
  }, [back, mode, confirm]);
  const msgRef = useRef<HTMLParagraphElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  // focus follows the result: a saved change or a delete moves to its status line, which says what happened
  useEffect(() => {
    if (msg) msgRef.current?.focus();
  }, [msg]);
  useEffect(() => {
    if (problem) problemRef.current?.focus();
  }, [problem]);
  useEffect(() => {
    if (confirm) confirmRef.current?.focus();
  }, [confirm]);
  const inForce = cal.rules.find((r) => r.state === 'current') ?? cal.rules[0]!;
  const minFrom = addLabelDays(cal.today.label, 1);
  const editing: CalendarRuleRecord | null =
    typeof mode === 'object' && mode ? (cal.rules.find((r) => r.id === mode.id) ?? null) : null;
  // not while this page's own delete of it is running or done
  const deletedElsewhere =
    typeof mode === 'object' &&
    mode !== null &&
    !editing &&
    (remove.variables?.id !== mode.id || remove.isError);
  useEffect(() => {
    if (!deletedElsewhere) return;
    setMode(null);
    setGone(true);
  }, [deletedElsewhere]);
  useEffect(() => {
    if (gone) goneRef.current?.focus();
  }, [gone]);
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
    <section ref={sectionRef} className="k2-card" aria-labelledby="k2-pd-rules-h">
      <h2 id="k2-pd-rules-h" className="k2-h" style={{ marginTop: 0 }}>
        Day start and shifts
      </h2>
      <p className="k2-note">
        A change starts on a date you pick and never changes the days before it, so saved reports
        keep their numbers. Times are in the site time zone ({cal.timeZone}).
      </p>
      {gone && (
        <p ref={goneRef} tabIndex={-1} role="alert" className="k2-msg bad">
          Someone deleted this rule. Nothing was saved.
        </p>
      )}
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
                        data-focus-key={`edit-${r.id}`}
                        disabledReason={reason ?? undefined}
                        onClick={() => {
                          presses.current += 1;
                          // `was`: the rule as the window shows it; a later reload does not move this
                          setMode({ id: r.id, was: wasOf(r), n: presses.current });
                          setGone(false);
                          setMsg(null);
                          setProblem(null);
                        }}
                      >
                        Edit
                      </Button>{' '}
                      {confirm?.id === r.id ? (
                        <>
                          <Button
                            ref={confirmRef}
                            size="sm"
                            variant="primary"
                            aria-label={`Confirm delete rule ${i + 1}`}
                            disabled={remove.isPending}
                            onClick={() =>
                              remove.mutate(confirm, {
                                onSuccess: () => {
                                  setConfirm(null);
                                  // an edit window of the rule just deleted goes with it
                                  setMode((m) =>
                                    typeof m === 'object' && m?.id === r.id ? null : m,
                                  );
                                  setProblem(null);
                                  setMsg('Rule deleted.');
                                },
                                onError: (err) => {
                                  // asked again, the next delete is of the rule as it is shown then
                                  if (err instanceof ApiError && err.status === 409)
                                    setConfirm(null);
                                  setMsg(null);
                                  setProblem(errorText(err));
                                },
                              })
                            }
                          >
                            Yes, delete
                          </Button>{' '}
                          <Button
                            size="sm"
                            onClick={() => {
                              setConfirm(null);
                              setBack(`delete-${r.id}`);
                            }}
                          >
                            Keep
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          aria-label={`Delete rule ${i + 1}`}
                          data-focus-key={`delete-${r.id}`}
                          disabledReason={reason ?? undefined}
                          onClick={() => {
                            setConfirm({ id: r.id, was: wasOf(r) });
                            setGone(false);
                          }}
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
      {problem && (
        <p ref={problemRef} tabIndex={-1} role="alert" className="k2-msg bad">
          {problem}
        </p>
      )}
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
            data-focus-key="add"
            disabledReason={reason ?? undefined}
            onClick={() => {
              setMode('add');
              setGone(false);
              setMsg(null);
              setProblem(null);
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
              // only the window that was saved: another may have been opened meanwhile
              setMode((m) => (m === 'add' ? null : m));
            })
          }
          onCancel={() => {
            setMode(null);
            setBack('add');
          }}
        />
      )}
      {editing && (
        <RuleFormView
          key={typeof mode === 'object' && mode ? mode.n : editing.id}
          initial={toRuleForm(editing, editing.effectiveFrom ?? '')}
          minFrom={minFrom}
          ctx={ctxFor(editing.effectiveFrom)}
          submitLabel="Save change"
          onSave={(f) =>
            edit
              .mutateAsync({
                id: editing.id,
                ...toInput(f),
                was: typeof mode === 'object' ? mode?.was : undefined,
              })
              .then(() => {
                setMsg('Change saved.');
                const saved = typeof mode === 'object' ? mode?.n : undefined;
                setMode((m) => (typeof m === 'object' && m?.n === saved ? null : m));
              })
          }
          onCancel={() => {
            setMode(null);
            setBack(`edit-${editing.id}`);
          }}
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
      {q.data && <Calendar key={q.data.siteId} cal={q.data} />}
      {q.data && <WeekStart cal={q.data} />}
    </div>
  );
}
