import { isTariffConfigured, type TariffDoc, type TariffVersion } from '@qtech-ems/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { permissionReason, useAuth, useDisabledReason } from '@/app/auth';
import { Button, Field, Select, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { ApiError } from '@/shared/api/client';
import { ChangeReview } from './ChangeReview';
import './setupCard.css';
import {
  hourLabel,
  missingText,
  toForm,
  validateTariff,
  type RateKey,
  type TariffForm,
} from './validate';
import {
  useLastMonthCost,
  useSaveTariff,
  useTariff,
  useTariffChange,
  useTariffVersions,
  type VersionChange,
} from './useTariff';

const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const money = (n: number | null) => (n === null ? '—' : `PKR ${pkr.format(n)}`);
const monthName = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'Asia/Karachi',
});

const RATES: { key: RateKey; label: string; hint: string }[] = [
  {
    key: 'offPeak',
    label: 'Off-peak rate (PKR per kWh)',
    hint: 'Every hour outside the peak windows.',
  },
  { key: 'peak', label: 'Peak rate (PKR per kWh)', hint: 'Needed once a peak window exists.' },
  {
    key: 'mdi',
    label: 'MDI charge (PKR per kW)',
    hint: 'On the highest demand of the month. Optional.',
  },
  { key: 'fixed', label: 'Fixed charge (PKR per month)', hint: 'Optional.' },
];

function Summary({ doc }: { doc: TariffDoc }) {
  const windows = doc.peakWindows.length
    ? doc.peakWindows.map((w) => `${hourLabel(w.startHour)} - ${hourLabel(w.endHour)}`).join(', ')
    : 'None';
  const rate = (n: number | null, unit: string) =>
    n === null ? 'Not set' : `${pkr.format(n)} ${unit}`;
  return (
    <table className="k2-tbl" aria-label="Saved tariff">
      <thead>
        <tr>
          <th scope="col">Component</th>
          <th scope="col">Window</th>
          <th scope="col">Rate</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Off-peak energy</td>
          <td>All other hours</td>
          <td>{rate(doc.offPeakRatePerKwh, 'PKR/kWh')}</td>
        </tr>
        <tr>
          <td>Peak energy</td>
          <td>{windows}</td>
          <td>{rate(doc.peakRatePerKwh, 'PKR/kWh')}</td>
        </tr>
        <tr>
          <td>MDI charge</td>
          <td>Monthly peak kW</td>
          <td>{rate(doc.mdiRatePerKw, 'PKR/kW')}</td>
        </tr>
        <tr>
          <td>Fixed charge</td>
          <td>Per month</td>
          <td>{rate(doc.fixedChargePerMonth, 'PKR')}</td>
        </tr>
      </tbody>
    </table>
  );
}

function Preview({ configured }: { configured: boolean }) {
  const q = useLastMonthCost(configured);
  const label = monthName.format(q.range.from);
  if (!configured)
    return (
      <p className="k2-note">
        Set the off-peak rate (and the peak rate if there is a peak window) to see last month&apos;s
        cost.
      </p>
    );
  if (q.isLoading) return <Skeleton height={48} />;
  if (q.isError || !q.data)
    return (
      <p role="alert" className="k2-msg bad">
        Could not compute last month&apos;s cost.
      </p>
    );
  const c = q.data.totals;
  return (
    <div data-testid="cost-preview">
      <p className="k2-note" style={{ marginBottom: 6 }}>
        Cost for last month with these rates ({label}): <b>{money(c.total)}</b>
      </p>
      <table className="k2-tbl" aria-label="Cost components for last month">
        <tbody>
          <tr>
            <td>Off-peak energy</td>
            <td>{money(c.offpeak)}</td>
          </tr>
          <tr>
            <td>Peak energy</td>
            <td>{money(c.peak)}</td>
          </tr>
          <tr>
            <td>MDI charge</td>
            <td>{money(c.mdi)}</td>
          </tr>
          <tr>
            <td>Fixed charge</td>
            <td>{money(c.fixed)}</td>
          </tr>
        </tbody>
      </table>
      {q.data.warnings.map((w) => (
        <p key={w} className="k2-note">
          {w}
        </p>
      ))}
    </div>
  );
}

/** A start date typed in the date field: `YYYY-MM-DD`. */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function TariffForm_({
  saved,
  withDate,
  startValue,
  startLocked,
  startTime,
  readOnlyReason,
  submitLabel,
  versioned,
  onCancel,
}: {
  saved: TariffDoc;
  /** Versions: show the "applies from" date field. */
  withDate?: boolean;
  startValue?: string;
  /** The first version always starts from the beginning. */
  startLocked?: boolean;
  /** The time of day (site time, HH:mm) of the version's start when it is not midnight: kept as it is. */
  startTime?: string;
  /** Set when the user may not save (replaces the settings.write check). */
  readOnlyReason?: string | null;
  submitLabel?: string;
  /** Save as a tariff version, with preview and confirmation. Default: the one-step save (SQL Server). */
  versioned?: {
    revision: string;
    change: (doc: TariffDoc, start: string) => VersionChange;
    onSaved: () => void;
  };
  onCancel?: () => void;
}) {
  const settingsReason = useDisabledReason('settings.write');
  const reason = readOnlyReason === undefined ? settingsReason : readOnlyReason;
  const save = useSaveTariff();
  const [form, setForm] = useState<TariffForm>(() => toForm(saved));
  const [start, setStart] = useState(startValue ?? '');
  const flow = useTariffChange(versioned?.revision ?? '', () => {
    setMsg('Tariff saved.');
    versioned?.onSaved();
  });
  const [msg, setMsg] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  // a version form opens with the focus on its first field (the button that opened it is gone)
  useEffect(() => {
    if (withDate) top.current?.querySelector<HTMLInputElement>('input:not([disabled])')?.focus();
  }, [withDate]);
  const v = validateTariff(form);
  const ro = !!reason;
  const needsDate = !!withDate && !startLocked;
  const dateOk = !needsDate || DATE_RE.test(start);
  // the first version may repeat rates the page already shows (stored before there were versions)
  const dirty =
    withDate || (!!versioned && isTariffConfigured(saved))
      ? true
      : JSON.stringify(v.doc) !== JSON.stringify(saved);
  const saveReason =
    reason ??
    (!v.doc
      ? 'Fix the highlighted fields first'
      : !dateOk
        ? 'Pick the date the new rates start'
        : !dirty
          ? 'No changes to save'
          : null);

  const setWindow = (i: number, k: 'start' | 'end', value: string) =>
    setForm((f) => ({
      ...f,
      windows: f.windows.map((w, j) => (j === i ? { ...w, [k]: value } : w)),
    }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (saveReason || !v.doc) return;
    if (versioned) {
      void flow.start(versioned.change(v.doc, start));
      return;
    }
    save.mutate(v.doc, {
      onSuccess: () => setMsg('Tariff saved.'),
      onError: (err) => setMsg(errorText(err)),
    });
  };

  const change = versioned && v.doc && dateOk ? versioned.change(v.doc, start) : null;
  const seenReview = flow.reviewOf(change);
  const review = seenReview?.confirmRequired ? seenReview : null;
  const working = save.isPending || flow.busy !== null;

  return (
    <form onSubmit={submit} noValidate>
      {ro && (
        <p role="status" className="k2-readonly">
          <b>{reason}.</b> You can read the tariff but not change it.
        </p>
      )}

      {withDate && (
        <div ref={top}>
          <Field
            label="Rates apply from (site date)"
            hint={
              startLocked
                ? 'The first version applies from the beginning.'
                : startTime
                  ? `From ${startTime} (site time) on this date. Earlier hours keep the rates they had.`
                  : 'From midnight of this date. Earlier hours keep the rates they had.'
            }
          >
            <TextInput
              type="date"
              value={startLocked ? '' : start}
              disabled={ro || startLocked}
              onChange={(e) => setStart(e.target.value)}
            />
          </Field>
        </div>
      )}

      <h2 className="k2-h">Peak windows (site time, PKT)</h2>
      <p className="k2-note">
        Every hour outside a peak window is off-peak. A window cannot cross midnight: add two (for
        example 22:00 to 24:00 and 00:00 to 02:00).
      </p>
      {form.windows.map((w, i) => (
        <div className="k2-row" key={i}>
          <Field label={`Window ${i + 1} start`} error={v.windowErrors[i]}>
            <Select
              value={w.start}
              disabled={ro}
              onChange={(e) => setWindow(i, 'start', e.target.value)}
            >
              <option value="">Hour</option>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Window ${i + 1} end`}>
            <Select
              value={w.end}
              disabled={ro}
              onChange={(e) => setWindow(i, 'end', e.target.value)}
            >
              <option value="">Hour</option>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h + 1} value={h + 1}>
                  {hourLabel(h + 1)}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            size="sm"
            aria-label={`Remove window ${i + 1}`}
            disabled={ro}
            onClick={() => setForm((f) => ({ ...f, windows: f.windows.filter((_, j) => j !== i) }))}
          >
            Remove
          </Button>
        </div>
      ))}
      {v.overlap && (
        <p role="alert" className="k2-msg bad">
          {v.overlap}
        </p>
      )}
      <Button
        size="sm"
        disabled={ro || form.windows.length >= 6}
        onClick={() => setForm((f) => ({ ...f, windows: [...f.windows, { start: '', end: '' }] }))}
      >
        Add peak window
      </Button>
      <div className="k2-strip" aria-hidden="true">
        {v.peakHours.map((on, h) => (
          <i key={h} className={on ? 'on' : ''} />
        ))}
      </div>
      <p className="k2-note" data-testid="coverage">
        {v.overlap ? 'Fix the overlap to see the coverage.' : v.coverage}
      </p>

      <h2 className="k2-h">Rates (PKR)</h2>
      <div className="k2-grid">
        {RATES.map((r) => (
          <Field key={r.key} label={r.label} hint={r.hint} error={v.rateErrors[r.key]}>
            <TextInput
              inputMode="decimal"
              value={form[r.key]}
              readOnly={ro}
              placeholder="Not set"
              onChange={(e) => setForm((f) => ({ ...f, [r.key]: e.target.value }))}
            />
          </Field>
        ))}
      </div>

      {v.schemaError && !ro && (
        <p role="alert" className="k2-msg bad" data-testid="form-problem">
          {v.schemaError}
        </p>
      )}
      {msg && (
        <p
          role={msg === 'Tariff saved.' ? 'status' : 'alert'}
          className={`k2-msg ${msg === 'Tariff saved.' ? 'ok' : 'bad'}`}
        >
          {msg}
        </p>
      )}
      {flow.error && (
        <p role="alert" className="k2-msg bad">
          {flow.error}
        </p>
      )}
      {flow.busy === 'preview' && (
        <p role="status" className="k2-note">
          {flow.working}
        </p>
      )}
      {review && <ChangeReview preview={review} />}
      <div className="k2-actions">
        {review && change ? (
          <>
            <Button
              variant="primary"
              disabled={working}
              onClick={() => void flow.confirm(change, review)}
            >
              {working ? 'Saving...' : 'Confirm and save'}
            </Button>
            <Button disabled={working} onClick={flow.cancel}>
              Back
            </Button>
          </>
        ) : (
          <Button
            type="submit"
            variant="primary"
            disabled={working}
            disabledReason={saveReason ?? undefined}
          >
            {save.isPending || flow.busy === 'save' ? 'Saving...' : (submitLabel ?? 'Save tariff')}
          </Button>
        )}
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        {!ro && !withDate && (
          <Button
            disabled={!dirty}
            onClick={() => {
              setForm(toForm(saved));
              setMsg(null);
            }}
          >
            Discard changes
          </Button>
        )}
      </div>
    </form>
  );
}

const dateLabel = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Karachi',
});
/** `HH:mm` of the start when it is not midnight (site time), else ''. */
const startTimeOf = (v: TariffVersion) => {
  const t = v.effectiveFrom ? v.effectiveFrom.slice(11, 16) : '';
  return t === '00:00' ? '' : t;
};
/** "from the beginning" / "from 1 Jan 2026" (add 12:00 when it does not start at midnight). */
const startLabel = (v: TariffVersion) =>
  v.effectiveFrom === null
    ? 'from the beginning'
    : `from ${dateLabel.format(new Date(v.effectiveFrom))}${startTimeOf(v) ? `, ${startTimeOf(v)}` : ''}`;
const startInput = (v: TariffVersion) => (v.effectiveFrom ? v.effectiveFrom.slice(0, 10) : '');
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Rate history (C-3): which rates applied from when, add a version from a date, change or delete one (admin). */
function RateHistory({ versions, revision }: { versions: TariffVersion[]; revision: string }) {
  const { can } = useAuth();
  const admin = can('tariff.manage');
  const reason = admin ? null : permissionReason('tariff.manage');
  const [mode, setMode] = useState<'add' | { id: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const inForce = versions.find((v) => v.inForce) ?? versions[0]!;
  const editing = typeof mode === 'object' && mode ? versions.find((v) => v.id === mode.id) : null;
  const section = useRef<HTMLElement>(null);
  /** The button to give the focus back to when a form closes (its label). */
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (mode === null && back.current) {
      section.current?.querySelector<HTMLElement>(`button[aria-label="${back.current}"]`)?.focus();
      back.current = null;
    }
  }, [mode]);
  const close = () => setMode(null);
  const removal = useTariffChange(revision, () => {
    setConfirm(null);
    setMsg('Version deleted.');
  });
  const toRemove: VersionChange | null = confirm ? { action: 'delete', id: confirm } : null;
  // Delete first asks what it would change; "Yes, delete" sends the confirmation of exactly that.
  const shownRemoval = removal.reviewOf(toRemove);
  const askDelete = (id: string) => {
    setConfirm(id);
    setMsg(null);
    void removal.ask({ action: 'delete', id }, revision);
  };

  return (
    <section className="k2-card" aria-labelledby="k2-history-h" ref={section}>
      <h2 id="k2-history-h" className="k2-h" style={{ marginTop: 0 }}>
        Rate history
      </h2>
      <p className="k2-note">
        Each hour is priced with the rates that applied at that time, so adding new rates from a
        date never changes the months before it. Now in force: version{' '}
        {versions.indexOf(inForce) + 1}, {startLabel(inForce)}.
      </p>
      <div
        className="k2-scroll"
        tabIndex={0}
        role="region"
        aria-label="Tariff versions, scrolls sideways"
      >
        <table className="k2-tbl" aria-label="Tariff versions">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Applies from</th>
              <th scope="col">Off-peak (PKR/kWh)</th>
              <th scope="col">Peak (PKR/kWh)</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v, i) => (
              <tr key={v.id}>
                <td>{i + 1}</td>
                <td>{cap(startLabel(v).replace(/^from /, i === 0 ? 'From ' : ''))}</td>
                <td>{v.tariff.offPeakRatePerKwh ?? 'Not set'}</td>
                <td>{v.tariff.peakRatePerKwh ?? 'Not set'}</td>
                <td>
                  {v.inForce
                    ? 'In force now'
                    : v.effectiveFrom && Date.parse(v.effectiveFrom) > Date.now()
                      ? 'Starts later'
                      : 'Earlier'}
                </td>
                <td>
                  <Button
                    size="sm"
                    aria-label={`Edit version ${i + 1}`}
                    disabledReason={reason ?? undefined}
                    onClick={() => {
                      back.current = `Edit version ${i + 1}`;
                      setMode({ id: v.id });
                      setMsg(null);
                    }}
                  >
                    Edit
                  </Button>{' '}
                  {i > 0 &&
                    (confirm === v.id ? (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          aria-label={`Confirm delete version ${i + 1}`}
                          disabled={removal.busy !== null || !shownRemoval}
                          onClick={() =>
                            void removal.confirm({ action: 'delete', id: v.id }, shownRemoval!)
                          }
                        >
                          Yes, delete
                        </Button>{' '}
                        <Button
                          size="sm"
                          onClick={() => {
                            setConfirm(null);
                            removal.cancel();
                          }}
                        >
                          Keep
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        aria-label={`Delete version ${i + 1}`}
                        disabledReason={reason ?? undefined}
                        onClick={() => askDelete(v.id)}
                      >
                        Delete
                      </Button>
                    ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {removal.busy === 'preview' && (
        <p role="status" className="k2-note">
          {removal.working}
        </p>
      )}
      {removal.error && (
        <p role="alert" className="k2-msg bad">
          {removal.error}
        </p>
      )}
      {shownRemoval?.confirmRequired && <ChangeReview preview={shownRemoval} />}
      {msg && (
        <p role="status" className="k2-msg ok">
          {msg}
        </p>
      )}
      {mode === null && (
        <div className="k2-actions">
          <Button
            variant="primary"
            aria-label="Add new rates from a date"
            disabledReason={reason ?? undefined}
            onClick={() => {
              back.current = 'Add new rates from a date';
              setMode('add');
              setMsg(null);
            }}
          >
            Add new rates from a date
          </Button>
        </div>
      )}
      {mode === 'add' && (
        <TariffForm_
          key="add"
          saved={inForce.tariff}
          withDate
          readOnlyReason={reason}
          submitLabel="Add rates"
          versioned={{
            revision,
            change: (doc, start) => ({ action: 'create', effectiveFrom: start, tariff: doc }),
            onSaved: () => {
              back.current = 'Add new rates from a date';
              setMsg('Rates added.');
              close();
            },
          }}
          onCancel={close}
        />
      )}
      {editing && (
        <TariffForm_
          key={editing.id}
          saved={editing.tariff}
          withDate
          startValue={startInput(editing)}
          startLocked={editing.effectiveFrom === null}
          startTime={startTimeOf(editing)}
          readOnlyReason={reason}
          submitLabel="Save version"
          versioned={{
            revision,
            change: (doc, start) => ({
              action: 'update',
              id: editing.id,
              // the date may change; the time of day of the start stays as it was (site time, +05:00)
              effectiveFrom:
                editing.effectiveFrom === null
                  ? null
                  : `${start}T${startTimeOf(editing) || '00:00'}:00+05:00`,
              tariff: doc,
            }),
            onSaved: () => {
              setMsg('Version saved.');
              close();
            },
          }}
          onCancel={close}
        />
      )}
    </section>
  );
}

export function TariffPage() {
  const q = useTariff();
  const vq = useTariffVersions();
  const { can } = useAuth();
  const [firstSaved, setFirstSaved] = useState(false);
  const versions = vq.data?.versions ?? [];
  // SQL Server keeps no versions (501): there the one-step save stays
  const oneStep = vq.error instanceof ApiError && vq.error.status === 501;
  const configured = q.data ? isTariffConfigured(q.data) : false;
  return (
    <div className="k2-page">
      <section className="k2-card" aria-labelledby="k2-tariff-h">
        <div className="k2-head">
          <h1 id="k2-tariff-h" className="k2-title">
            Tariff
          </h1>
          {q.data && (
            <span className={`k2-state ${configured ? 'ok' : ''}`}>
              {configured ? 'Configured' : 'Not set'}
            </span>
          )}
        </div>
        <p className="k2-sub">Time-of-use energy rates, MDI and fixed charges, in PKR</p>
        {(q.isLoading || vq.isLoading) && <Skeleton height={160} />}
        {q.isError && (
          <p role="alert" className="k2-msg bad">
            Could not load the tariff.
          </p>
        )}
        {vq.isError && !oneStep && (
          <p role="alert" className="k2-msg bad">
            Could not load the rate history, so rates cannot be changed now. Reload the page.
          </p>
        )}
        {q.data && (
          <>
            {!configured && (
              <p className="k2-note">
                Rates are not set yet ({missingText(q.data)}). Cost gadgets show &quot;Set tariff
                rates in Setup&quot; until they are.
              </p>
            )}
            <Summary doc={q.data} />
            {oneStep && <TariffForm_ saved={q.data} />}
            {vq.data && versions.length === 0 && (
              <TariffForm_
                saved={q.data}
                readOnlyReason={can('tariff.manage') ? null : permissionReason('tariff.manage')}
                submitLabel="Save rates"
                versioned={{
                  revision: vq.data.revision,
                  change: (doc) => ({ action: 'create', effectiveFrom: null, tariff: doc }),
                  onSaved: () => setFirstSaved(true),
                }}
              />
            )}
            {firstSaved && versions.length > 0 && (
              <p role="status" className="k2-msg ok">
                Tariff saved.
              </p>
            )}
            {versions.length > 0 && (
              <p className="k2-note">
                The rates have a history (see below). To change a rate, add new rates from a date or
                edit a version.
              </p>
            )}
          </>
        )}
      </section>
      {versions.length >= 1 && <RateHistory versions={versions} revision={vq.data!.revision} />}
      {q.data && (
        <section className="k2-card" aria-labelledby="k2-preview-h">
          <h2 id="k2-preview-h" className="k2-h" style={{ marginTop: 0 }}>
            Preview
          </h2>
          <Preview configured={configured} />
        </section>
      )}
    </div>
  );
}
