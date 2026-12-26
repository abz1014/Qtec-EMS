import type { KpiDenominator, KpiPeriodGrain } from '@qtech-ems/contracts';
import { KPI_PERIOD_GRAINS, siteParts } from '@qtech-ems/contracts';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useAuth, useDisabledReason } from '@/app/auth';
import { Button, Dialog, EmptyState, Field, HScroll, Select, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useActiveSite } from '@/shared/site';
import '../v2/tariff/setupCard.css';
import './kpiInputs.css';
import {
  GRAIN_LABEL,
  MONTHS,
  enteredAtLabel,
  idForName,
  parseValue,
  plainNumber,
  periodInputOf,
  periodLabel,
  periodStartOf,
  sortEntries,
  validName,
  validUnit,
  valueLabel,
  type PeriodInput,
} from './model';
import { useKpiInputs, useSaveKpiInputs } from './useKpiInputs';

type Modal =
  | { kind: 'add' }
  | { kind: 'edit'; entry: KpiDenominator }
  | { kind: 'remove'; entry: KpiDenominator }
  | null;

const EDIT_REASON = 'Engineers and admins can change this';
const ADJ: Record<KpiPeriodGrain, string> = { day: 'daily', month: 'monthly', year: 'yearly' };

const wasOf = ({ name, unit, value }: KpiDenominator) => ({ name, unit, value });

function EntryDialog({
  siteId,
  entry,
  entries,
  onClose,
  onSaved,
}: {
  siteId: string;
  /** Set when editing: name, unit and value change, the period stays. */
  entry: KpiDenominator | null;
  entries: readonly KpiDenominator[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const save = useSaveKpiInputs(siteId);
  const editing = entry !== null;
  // the default period is this month in site time (PKT), not the browser's time zone
  const now = siteParts(Date.now());
  const [name, setName] = useState(entry?.name ?? '');
  const [unit, setUnit] = useState(entry?.unit ?? '');
  const [unitTouched, setUnitTouched] = useState(false);
  const [period, setPeriod] = useState<PeriodInput>(
    entry
      ? periodInputOf(entry.periodGrain, entry.periodStart)
      : {
          grain: 'month',
          day: '',
          month: String(now.m + 1),
          year: String(now.y),
        },
  );
  const [value, setValue] = useState(entry ? plainNumber(entry.value) : '');
  const [submitted, setSubmitted] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const nameErr = validName(name);
  const unitErr = validUnit(unit);
  const valueRes = parseValue(value);
  const periodRes = periodStartOf(period);
  const id = entry ? entry.id : idForName(name, entries);
  const existing =
    !editing && 'iso' in periodRes
      ? entries.find((e) => e.id === id && Date.parse(e.periodStart) === Date.parse(periodRes.iso))
      : undefined;

  // the id already has entries of another period type: the server refuses the save, so say so before it
  const conflict =
    !editing && 'iso' in periodRes
      ? entries.find(
          (e) =>
            e.id === id &&
            e.periodGrain !== period.grain &&
            Date.parse(e.periodStart) !== Date.parse(periodRes.iso),
        )
      : undefined;

  const onName = (v: string) => {
    setName(v);
    if (editing) return;
    // A name that already exists brings its unit and period type along (until the user typed a unit).
    const known = entries.find((e) => e.name.trim().toLowerCase() === v.trim().toLowerCase());
    if (known && !unitTouched) {
      setUnit(known.unit);
      setPeriod((p) => ({ ...p, grain: known.periodGrain }));
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    setSubmitted(true);
    setErr(null);
    if (nameErr || unitErr || 'error' in valueRes || 'error' in periodRes) return;
    save.mutate(
      {
        entries: [
          {
            id,
            name: name.trim(),
            unit: unit.trim(),
            periodGrain: editing ? entry.periodGrain : period.grain,
            periodStart: editing ? entry.periodStart : periodRes.iso,
            value: valueRes.value,
            // what this window replaces: the server refuses when it is something else by now
            was: editing ? wasOf(entry) : existing ? wasOf(existing) : null,
          },
        ],
      },
      { onSuccess: onSaved, onError: (er) => setErr(errorText(er)) },
    );
  };

  const names = [...new Set(entries.map((e) => e.name))];
  const setP = (k: keyof PeriodInput, v: string) => setPeriod((p) => ({ ...p, [k]: v }));

  return (
    <Dialog open title={editing ? 'Edit KPI input' : 'Add KPI input'} onClose={onClose}>
      <form className="kpi-form" onSubmit={submit} noValidate>
        {!editing && (
          <>
            <Field label="Name" error={submitted ? (nameErr ?? undefined) : undefined}>
              <TextInput
                autoComplete="off"
                list="kpi-names"
                maxLength={120}
                placeholder="e.g. Production units"
                value={name}
                onChange={(e) => onName(e.target.value)}
              />
            </Field>
            <datalist id="kpi-names">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <Field label="Unit" error={submitted ? (unitErr ?? undefined) : undefined}>
              <TextInput
                autoComplete="off"
                maxLength={32}
                placeholder="e.g. units, m², tonnes"
                value={unit}
                onChange={(e) => {
                  setUnitTouched(true);
                  setUnit(e.target.value);
                }}
              />
            </Field>
          </>
        )}
        {editing ? (
          <>
            <p className="kpi-fixed">
              Name: <b>{entry.name}</b>
              <br />
              Unit: <b>{entry.unit}</b>
              <br />
              Period: <b>{periodLabel(entry.periodGrain, entry.periodStart)}</b> (
              {entry.periodGrain})
            </p>
            <p className="kpi-note kpi-note-static">
              To rename or change the unit, remove the entry and add it again. The same goes for the
              period.
            </p>
          </>
        ) : (
          <>
            <Field label="Period type">
              <Select
                value={period.grain}
                onChange={(e) => setP('grain', e.target.value as KpiPeriodGrain)}
              >
                {KPI_PERIOD_GRAINS.map((g) => (
                  <option key={g} value={g}>
                    {GRAIN_LABEL[g]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="kpi-period">
              {period.grain === 'day' && (
                <Field
                  label="Date"
                  error={submitted && 'error' in periodRes ? periodRes.error : undefined}
                >
                  <TextInput
                    type="date"
                    value={period.day}
                    onChange={(e) => setP('day', e.target.value)}
                  />
                </Field>
              )}
              {period.grain === 'month' && (
                <Field label="Month">
                  <Select value={period.month} onChange={(e) => setP('month', e.target.value)}>
                    {MONTHS.map((m, i) => (
                      <option key={m} value={i + 1}>
                        {m}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {period.grain !== 'day' && (
                <Field
                  label="Year"
                  error={submitted && 'error' in periodRes ? periodRes.error : undefined}
                >
                  <TextInput
                    inputMode="numeric"
                    maxLength={4}
                    value={period.year}
                    onChange={(e) => setP('year', e.target.value)}
                  />
                </Field>
              )}
            </div>
          </>
        )}
        <Field label="Value" error={submitted && 'error' in valueRes ? valueRes.error : undefined}>
          <TextInput
            inputMode="decimal"
            autoComplete="off"
            placeholder="e.g. 1200"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
        <p
          role="status"
          className={`kpi-note${conflict && !err ? ' warn' : ''}`}
          data-testid="kpi-replace-note"
        >
          {conflict && !err
            ? `${conflict.name} is entered per ${conflict.periodGrain}; it cannot also have a ${period.grain} entry.`
            : existing
              ? existing.periodGrain === period.grain
                ? `This period already has ${valueLabel(existing.value)} ${existing.unit}. Saving replaces it.`
                : `Saving replaces the ${periodLabel(existing.periodGrain, existing.periodStart)} ${ADJ[existing.periodGrain]} entry with a ${ADJ[period.grain]} one.`
              : ''}
        </p>
        {err && (
          <p role="alert" className="kpi-err">
            {err}
          </p>
        )}
        <div className="kpi-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" aria-disabled={save.isPending || undefined}>
            {save.isPending ? 'Saving...' : editing ? 'Save changes' : 'Add entry'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({
  siteId,
  entry,
  onClose,
  onDone,
}: {
  siteId: string;
  entry: KpiDenominator;
  onClose: () => void;
  onDone: () => void;
}) {
  const save = useSaveKpiInputs(siteId);
  const [err, setErr] = useState<string | null>(null);
  const label = periodLabel(entry.periodGrain, entry.periodStart);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    setErr(null);
    save.mutate(
      { remove: [{ id: entry.id, periodStart: entry.periodStart, was: wasOf(entry) }] },
      { onSuccess: onDone, onError: (er) => setErr(errorText(er)) },
    );
  };
  return (
    <Dialog open title="Remove entry" onClose={onClose}>
      <form className="kpi-form" onSubmit={submit}>
        <p className="kpi-fixed">
          Remove <b>{entry.name}</b>, {label} ({valueLabel(entry.value)} {entry.unit})? Anything
          that divides by this figure shows no value for that period until you enter it again.
        </p>
        {err && (
          <p role="alert" className="kpi-err">
            {err}
          </p>
        )}
        <div className="kpi-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" aria-disabled={save.isPending || undefined}>
            {save.isPending ? 'Removing...' : 'Remove'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function KpiInputsPage() {
  const { siteId, isLoading: sitesLoading } = useActiveSite();
  const { can } = useAuth();
  const reason = useDisabledReason('settings.write');
  const q = useKpiInputs(siteId);
  const [modal, setModal] = useState<Modal>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useMemo(() => sortEntries(q.data?.entries ?? []), [q.data]);
  const canEdit = can('settings.write');
  const [saved, setSaved] = useState<string | null>(null);
  const close = () => setModal(null);
  // an open window and a status line belong to the site they were opened for
  const shownSite = useRef(siteId);
  useEffect(() => {
    if (shownSite.current && shownSite.current !== siteId) {
      setModal(null);
      setSaved(null);
    }
    shownSite.current = siteId;
  }, [siteId]);

  return (
    <div className="k2-page kpi-page">
      <section className="k2-card" aria-labelledby="kpi-h">
        <div className="k2-head">
          <h1 ref={heading} tabIndex={-1} id="kpi-h" className="k2-title">
            KPI inputs
          </h1>
          <span className="kpi-add">
            <Button
              size="sm"
              variant="primary"
              disabledReason={reason ? EDIT_REASON : undefined}
              disabled={!siteId}
              onClick={() => {
                setSaved(null);
                setModal({ kind: 'add' });
              }}
            >
              Add entry
            </Button>
          </span>
        </div>
        <p className="k2-sub kpi-lead">
          Figures that energy is divided by, such as production units or floor area, entered for
          each day, month or year. Times are site time (PKT).
        </p>
        {!canEdit && (
          <p role="status" className="k2-readonly">
            <b>Engineers and admins can change this.</b> You can read these figures but not change
            them.
          </p>
        )}
        <p role="status" className="k2-msg ok kpi-saved" data-testid="kpi-saved">
          {saved ?? ''}
        </p>
        {(sitesLoading || q.isLoading) && <Skeleton height={120} />}
        {(q.isError || (!sitesLoading && !siteId)) && (
          <p role="alert" className="kpi-err">
            Could not load the KPI inputs.
          </p>
        )}
        {q.data && rows.length === 0 && (
          <EmptyState
            as="h2"
            title="No KPI inputs yet"
            description={
              canEdit ? 'Use Add entry to enter the first figure.' : 'Nothing has been entered yet.'
            }
          />
        )}
        {rows.length > 0 && (
          <HScroll role="region" aria-label="KPI inputs table" tabIndex={0}>
            <table className="q-table q-stack">
              <caption className="sr-only">KPI inputs by period</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Period</th>
                  <th scope="col" className="kpi-num">
                    Value
                  </th>
                  <th scope="col">Entered by</th>
                  <th scope="col">Entered at (PKT)</th>
                  {canEdit && (
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => {
                  const label = periodLabel(e.periodGrain, e.periodStart);
                  const who = `${e.name}, ${label}`;
                  return (
                    <tr key={`${e.id}|${e.periodStart}`}>
                      <td className="font-semibold kpi-name" data-label="Name">
                        {e.name}
                      </td>
                      <td data-label="Unit">{e.unit}</td>
                      <td data-label="Period">
                        <span className="kpi-per">
                          {label}
                          <span className="kpi-grain">{e.periodGrain}</span>
                        </span>
                      </td>
                      <td className="kpi-num" data-label="Value">
                        {valueLabel(e.value)} {e.unit}
                      </td>
                      <td className="kpi-nw" data-label="Entered by">
                        {e.enteredBy ?? '—'}
                      </td>
                      <td className="kpi-nw" data-label="Entered at (PKT)">
                        {enteredAtLabel(e.enteredAt)}
                      </td>
                      {canEdit && (
                        <td>
                          <div className="kpi-actions">
                            <Button
                              size="sm"
                              aria-label={`Edit ${who}`}
                              onClick={() => {
                                setSaved(null);
                                setModal({ kind: 'edit', entry: e });
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              aria-label={`Remove ${who}`}
                              onClick={() => {
                                setSaved(null);
                                setModal({ kind: 'remove', entry: e });
                              }}
                            >
                              Remove
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </HScroll>
        )}
      </section>
      {siteId && modal?.kind === 'add' && (
        <EntryDialog
          siteId={siteId}
          entry={null}
          entries={rows}
          onClose={close}
          onSaved={() => {
            close();
            setSaved('Entry saved.');
          }}
        />
      )}
      {siteId && modal?.kind === 'edit' && (
        <EntryDialog
          siteId={siteId}
          entry={modal.entry}
          entries={rows}
          onClose={close}
          onSaved={() => {
            close();
            setSaved('Entry saved.');
          }}
        />
      )}
      {siteId && modal?.kind === 'remove' && (
        <RemoveDialog
          siteId={siteId}
          entry={modal.entry}
          onClose={close}
          onDone={() => {
            close();
            setSaved('Entry removed.');
            // the row (and its Remove button) is gone: put focus on the page heading, not on the page body
            window.setTimeout(() => heading.current?.focus(), 0);
          }}
        />
      )}
    </div>
  );
}
