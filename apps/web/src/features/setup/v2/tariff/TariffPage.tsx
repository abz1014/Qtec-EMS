import { isTariffConfigured, type TariffDoc } from '@qtech-ems/contracts';
import { useState, type FormEvent } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Select, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import './setupCard.css';
import {
  hourLabel,
  missingText,
  toForm,
  validateTariff,
  type RateKey,
  type TariffForm,
} from './validate';
import { useLastMonthCost, useSaveTariff, useTariff } from './useTariff';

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

function TariffForm_({ saved }: { saved: TariffDoc }) {
  const reason = useDisabledReason('settings.write');
  const save = useSaveTariff();
  const [form, setForm] = useState<TariffForm>(() => toForm(saved));
  const [msg, setMsg] = useState<string | null>(null);
  const v = validateTariff(form);
  const ro = !!reason;
  const dirty = JSON.stringify(v.doc) !== JSON.stringify(saved);
  const saveReason =
    reason ?? (!v.doc ? 'Fix the highlighted fields first' : !dirty ? 'No changes to save' : null);

  const setWindow = (i: number, k: 'start' | 'end', value: string) =>
    setForm((f) => ({
      ...f,
      windows: f.windows.map((w, j) => (j === i ? { ...w, [k]: value } : w)),
    }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (saveReason || !v.doc) return;
    save.mutate(v.doc, {
      onSuccess: () => setMsg('Tariff saved.'),
      onError: (err) => setMsg(errorText(err)),
    });
  };

  return (
    <form onSubmit={submit} noValidate>
      {ro && (
        <p role="status" className="k2-readonly">
          <b>{reason}.</b> You can read the tariff but not change it.
        </p>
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

      {!v.doc && (
        <p role="alert" className="k2-msg bad" data-testid="form-problem">
          Some tariff values are not valid, so Save is off. Fix the highlighted fields, then save.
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
      <div className="k2-actions">
        <Button
          type="submit"
          variant="primary"
          disabled={save.isPending}
          disabledReason={saveReason ?? undefined}
        >
          {save.isPending ? 'Saving...' : 'Save tariff'}
        </Button>
        {!ro && (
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

export function TariffPage() {
  const q = useTariff();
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
        {q.isLoading && <Skeleton height={160} />}
        {q.isError && (
          <p role="alert" className="k2-msg bad">
            Could not load the tariff.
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
            <TariffForm_ saved={q.data} />
          </>
        )}
      </section>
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
