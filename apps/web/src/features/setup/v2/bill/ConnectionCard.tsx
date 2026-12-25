import {
  billingSettingsOf,
  type BillingIncomer,
  type BillingPeriod,
  type SanctionedLoad,
  type UtilityBillingResponse,
  type UtilityConnection,
} from '@qtech-ems/contracts';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Field, TextInput } from '@/design';
import {
  BILLING_DAY_HINT,
  billSourceText,
  billWords,
  billWordsFull,
  changedBills,
  dateProblem,
  DEMAND_CHOICES,
  isLongBill,
  isShortBill,
  kwText,
  LONG_BILL_DAYS,
  longDate,
  nameProblem,
  parseBillingDay,
  parseKw,
  SHORT_BILL_DAYS,
} from './model';
import { ConfirmDelete, EditForm, useOpenForm } from './parts';
import { useBillingWrite, useWriteProblem, type Write } from './useBilling';

/** How many bill dates show before "Show all". */
const DATES_SHOWN = 4;
const PREVIEW_SHOWN = 4;

export interface CardProps {
  state: UtilityBillingResponse;
  connection: UtilityConnection;
  canManage: boolean;
  canDates: boolean;
  /** Assigning meters is offered only with several bills or a meter in none. */
  assign: boolean;
  meterName: (deviceId: string) => string;
}

/** Sends a write; null when saved, else the words to show. */
type Send = (w: Write, sentRevision?: number) => Promise<string | null>;

const withRevision = (path: string, revision: number) => `${path}?revision=${revision}`;

/** The bills a change would alter, said before it is saved. */
function Preview({ bills }: { bills: BillingPeriod[] }) {
  if (bills.length === 0) return <p className="k2-note">No bill changes.</p>;
  // the odd ones first, so that a warning never hides behind "and N more"
  const odd = (b: BillingPeriod) => Number(isLongBill(b) || isShortBill(b));
  const ordered = [...bills].sort((a, b) => odd(b) - odd(a));
  return (
    <div className="bill-preview" role="status">
      <p>After saving, these bills change:</p>
      <ul>
        {ordered.slice(0, PREVIEW_SHOWN).map((b) => (
          <li key={b.startDate}>
            {billWordsFull(b)} ({b.days} days)
          </li>
        ))}
      </ul>
      {bills.length > PREVIEW_SHOWN && <p>And {bills.length - PREVIEW_SHOWN} more.</p>}
      {bills.some(isLongBill) && (
        <p className="bill-warn">
          A bill would be longer than {LONG_BILL_DAYS} days. Check the dates; you can still save.
        </p>
      )}
      {bills.some(isShortBill) && (
        <p className="bill-warn">
          A bill would be shorter than {SHORT_BILL_DAYS} days. Check the dates; you can still save.
        </p>
      )}
    </div>
  );
}

function NameForm({
  c,
  timeZone,
  send,
  done,
}: {
  c: UtilityConnection;
  timeZone: string;
  send: Send;
  done: () => void;
}) {
  const [name, setName] = useState(c.name);
  const [day, setDay] = useState(c.billingDay === null ? '' : String(c.billingDay));
  const d = parseBillingDay(day);
  const several = c.incomerDeviceIds.length > 1;
  const [demand, setDemand] = useState(c.demandCombination);
  const nameError = nameProblem(name);
  const moved = !d.error && d.value !== c.billingDay;
  return (
    <EditForm
      label={`Settings of ${c.name}`}
      blocked={nameError || d.error ? 'Fix the highlighted fields first' : undefined}
      onCancel={done}
      onSubmit={async () => {
        const failed = await send(
          {
            method: 'PUT',
            path: `/connections/${c.id}`,
            body: {
              revision: c.revision,
              name: name.trim(),
              billingDay: d.value,
              // left out = kept
              ...(several && { demandCombination: demand }),
            },
          },
          c.revision,
        );
        if (failed === null) done();
        return failed;
      }}
    >
      <div className="k2-grid">
        <Field label="Name" error={nameError}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Billing day (1 to 31)" hint={BILLING_DAY_HINT} error={d.error}>
          <TextInput inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
      </div>
      {several && (
        <fieldset className="bill-meters bill-demand">
          <legend>Demand of the main meters</legend>
          {DEMAND_CHOICES.map((o) => (
            <label key={o.value}>
              <input
                type="radio"
                name={`demand-${c.id}`}
                checked={demand === o.value}
                onChange={() => setDemand(o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
          <p className="k2-note">The second option has no effect yet.</p>
        </fieldset>
      )}
      {moved && (
        <Preview
          bills={changedBills(
            billingSettingsOf(c),
            { enteredDates: c.billDates, billingDay: d.value },
            timeZone,
            [c.currentBill.startDate, c.currentBill.endDate],
          )}
        />
      )}
    </EditForm>
  );
}

function DateForm({
  c,
  from,
  timeZone,
  send,
  done,
}: {
  c: UtilityConnection;
  /** The date being changed; absent when adding. */
  from?: string;
  timeZone: string;
  send: Send;
  done: () => void;
}) {
  const [date, setDate] = useState(from ?? '');
  const [touched, setTouched] = useState(false);
  const taken = date !== from && c.billDates.includes(date);
  const error = taken ? 'This date is already entered' : dateProblem(date);
  const base = `/connections/${c.id}/bill-dates`;
  return (
    <EditForm
      label={from ? `Change the bill date ${longDate(from)}` : 'Add a bill date'}
      blocked={error ? 'Pick a date that is not entered yet' : undefined}
      onCancel={done}
      onSubmit={async () => {
        const failed = await send(
          from
            ? { method: 'PUT', path: `${base}/${from}`, body: { date } }
            : { method: 'POST', path: base, body: { date } },
        );
        if (failed === null) done();
        return failed;
      }}
    >
      <Field
        label="Meter-reading date"
        hint="The date on the bill when the meter was read. That day belongs to the new bill, which starts at midnight."
        error={(date || touched) && error ? error : undefined}
      >
        <TextInput
          type="date"
          min="2000-01-01"
          max="2100-12-31"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          onBlur={() => setTouched(true)}
        />
      </Field>
      {!error && date !== from && (
        <Preview
          bills={changedBills(
            billingSettingsOf(c),
            {
              billingDay: c.billingDay,
              enteredDates: [...c.billDates.filter((d) => d !== from), date],
            },
            timeZone,
            from ? [from, date] : [date],
          )}
        />
      )}
    </EditForm>
  );
}

function LoadForm({
  c,
  load,
  send,
  done,
}: {
  c: UtilityConnection;
  load?: SanctionedLoad;
  send: Send;
  done: () => void;
}) {
  const [kw, setKw] = useState(load ? String(load.kw) : '');
  const [start, setStart] = useState(load?.startDate ?? '');
  const [touched, setTouched] = useState(false);
  const k = parseKw(kw);
  const taken = c.sanctionedLoads.some((l) => l.id !== load?.id && (l.startDate ?? '') === start);
  const dateError =
    (start === '' ? undefined : dateProblem(start)) ??
    (taken
      ? start
        ? 'There is already a load from this date'
        : 'There is already a load from the beginning: pick a start date'
      : undefined);
  const base = `/connections/${c.id}/sanctioned-loads`;
  return (
    <EditForm
      label={load ? 'Change the sanctioned load' : 'Add a sanctioned load'}
      blocked={k.error || dateError ? 'Fix the highlighted fields first' : undefined}
      onCancel={done}
      onSubmit={async () => {
        const body = { startDate: start || null, kw: k.value };
        const failed = load
          ? await send(
              {
                method: 'PUT',
                path: `${base}/${load.id}`,
                body: { revision: c.revision, ...body },
              },
              c.revision,
            )
          : await send(
              { method: 'POST', path: base, body: { revision: c.revision, ...body } },
              c.revision,
            );
        if (failed === null) done();
        return failed;
      }}
    >
      <div className="k2-grid">
        <Field label="Sanctioned load (kW)" error={kw || touched ? k.error : undefined}>
          <TextInput
            inputMode="decimal"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            onBlur={() => setTouched(true)}
          />
        </Field>
        <Field
          label="Applies from"
          hint="Empty = from the beginning. It holds until the next one starts. A change in the middle of a bill splits the charge by days."
          error={dateError}
        >
          <TextInput
            type="date"
            min="2000-01-01"
            max="2100-12-31"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
      </div>
    </EditForm>
  );
}

export const retiredText = (i: BillingIncomer | undefined, timeZone: string): string => {
  if (!i?.retiredAt) return '';
  const on = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(new Date(i.retiredAt));
  return ` (retired ${on}, still counts before that)`;
};

function MetersForm({
  state,
  c,
  meterName,
  send,
  done,
}: {
  state: UtilityBillingResponse;
  c: UtilityConnection;
  meterName: (id: string) => string;
  send: Send;
  done: () => void;
}) {
  const [picked, setPicked] = useState<string[]>(c.assignedDeviceIds);
  // the meters that can feed a bill, and any stored one that no longer counts, so that it can be taken off
  const rows = state.incomers.filter((i) => i.assignable || picked.includes(i.deviceId));
  const otherBill = (i: BillingIncomer) =>
    state.connections.find((x) => x.id !== c.id && x.assignedDeviceIds.includes(i.deviceId));
  return (
    <EditForm
      label={`Main meters of ${c.name}`}
      submitLabel="Save meters"
      onCancel={done}
      onSubmit={async () => {
        const failed = await send(
          {
            method: 'PUT',
            path: `/connections/${c.id}/incomers`,
            body: { revision: c.revision, deviceIds: picked },
          },
          c.revision,
        );
        if (failed === null) done();
        return failed;
      }}
    >
      <fieldset className="bill-meters">
        <legend>Main meters on this bill</legend>
        {rows.map((i) => {
          const other = otherBill(i);
          const checked = picked.includes(i.deviceId);
          return (
            <label key={i.deviceId}>
              <input
                type="checkbox"
                checked={checked}
                // a ticked meter can always be unticked
                disabled={!!other && !checked}
                onChange={(e) =>
                  setPicked((p) =>
                    e.target.checked ? [...p, i.deviceId] : p.filter((d) => d !== i.deviceId),
                  )
                }
              />
              <span>
                {meterName(i.deviceId)}
                {retiredText(i, state.timeZone)}
                {other && ` (on ${other.name})`}
                {!i.assignable && ' (no longer counted)'}
              </span>
            </label>
          );
        })}
      </fieldset>
      {c.assignedDeviceIds.some((d) => !picked.includes(d)) && (
        <p className="bill-warn" role="status">
          Taking a meter off changes past bills too, not only the next one.
        </p>
      )}
    </EditForm>
  );
}

export function ConnectionCard({
  state,
  connection: c,
  canManage,
  canDates,
  assign,
  meterName,
}: CardProps) {
  const form = useOpenForm();
  const [allDates, setAllDates] = useState(false);
  const write = useBillingWrite(state.siteId);
  const problem = useWriteProblem(state.siteId);
  const send: Send = async (w, sentRevision) => {
    try {
      await write.mutateAsync(w);
      return null;
    } catch (e) {
      return problem(e, c.id, sentRevision, w.method === 'DELETE');
    }
  };
  /** `revision` is sent for the connection and its loads; a bill date is deleted without one. */
  const remove = async (key: string, path: string, revision?: number) => {
    const failed = await send(
      { method: 'DELETE', path: revision ? withRevision(path, revision) : path },
      revision,
    );
    if (failed === null) form.close(key);
    return failed;
  };
  const id = `bill-${c.id}`;
  // a row with an open form stays when somebody else removed it, so that the typed value and the words stay
  const seenLoads = useRef(new Map<string, SanctionedLoad>());
  for (const l of c.sanctionedLoads) seenLoads.current.set(l.id, l);
  const openDate = /^(?:del)?date-(.+)$/.exec(form.open ?? '')?.[1];
  const openLoad = seenLoads.current.get(/^(?:del)?load-(.+)$/.exec(form.open ?? '')?.[1] ?? '');
  const shown = allDates ? c.billDates : c.billDates.slice(-DATES_SHOWN);
  const dates = openDate && !shown.includes(openDate) ? [...shown, openDate].sort() : shown;
  const loads =
    openLoad && !c.sanctionedLoads.some((l) => l.id === openLoad.id)
      ? [...c.sanctionedLoads, openLoad]
      : c.sanctionedLoads;
  const meters = c.incomerDeviceIds.map(
    (d) =>
      `${meterName(d)}${retiredText(
        state.incomers.find((i) => i.deviceId === d),
        state.timeZone,
      )}`,
  );

  return (
    <section className="k2-card" aria-labelledby={`${id}-h`} ref={form.card}>
      <div className="bill-head">
        <h2 id={`${id}-h`} className="bill-name" tabIndex={-1}>
          {c.name}
        </h2>
        {canManage && form.open !== 'name' && (
          <Button
            size="sm"
            data-focus="name"
            aria-label={`Edit name and billing day of ${c.name}`}
            onClick={() => form.show('name')}
          >
            Edit
          </Button>
        )}
      </div>
      <p className="bill-now">This bill: {billWords(c.currentBill)}</p>
      <p className="k2-note">{billSourceText(c.currentBill)}</p>
      {isShortBill(c.currentBill) && (
        <p className="bill-warn">
          This bill is shorter than {SHORT_BILL_DAYS} days. Check the bill dates below.
        </p>
      )}

      <dl className="bill-facts">
        <dt>Billing day</dt>
        <dd>
          {c.billingDay !== null ? (
            `Day ${c.billingDay} of each month`
          ) : (
            <>
              <b>Not set.</b> A month with no entered date is billed from the 1st.
            </>
          )}
        </dd>
        <dt>Main meters</dt>
        <dd>
          {meters.length > 0 ? (
            meters.join(', ')
          ) : (
            <>
              <b>None.</b> This bill has no meter, so it has no energy or demand.
            </>
          )}
        </dd>
        {meters.length > 1 && (
          <>
            <dt>Demand</dt>
            <dd>{DEMAND_CHOICES.find((o) => o.value === c.demandCombination)!.label}</dd>
          </>
        )}
      </dl>
      {form.open === 'name' && (
        <NameForm c={c} timeZone={state.timeZone} send={send} done={() => form.close('name')} />
      )}
      {canManage && assign && form.open !== 'meters' && (
        <Button
          size="sm"
          data-focus="meters"
          aria-label={`Choose meters for ${c.name}`}
          onClick={() => form.show('meters')}
        >
          Choose meters
        </Button>
      )}
      {form.open === 'meters' && (
        <MetersForm
          state={state}
          c={c}
          meterName={meterName}
          send={send}
          done={() => form.close('meters')}
        />
      )}

      <h3 className="k2-h">Bill dates</h3>
      {dates.length === 0 ? (
        <p className="k2-note">No bill date entered yet.</p>
      ) : (
        <ul className="bill-rows" aria-label={`Bill dates of ${c.name}`}>
          {dates.map((d) => (
            <li key={d}>
              <span>{longDate(d)}</span>
              {canDates && (
                <span className="bill-acts">
                  <Button
                    size="sm"
                    data-focus={`date-${d}`}
                    aria-label={`Change bill date ${longDate(d)}`}
                    onClick={() => form.show(`date-${d}`)}
                  >
                    Change
                  </Button>
                  <Button
                    size="sm"
                    data-focus={`deldate-${d}`}
                    aria-label={`Delete bill date ${longDate(d)}`}
                    onClick={() => form.show(`deldate-${d}`)}
                  >
                    Delete
                  </Button>
                </span>
              )}
              {form.open === `date-${d}` && (
                <DateForm
                  c={c}
                  from={d}
                  timeZone={state.timeZone}
                  send={send}
                  done={() => form.close(`date-${d}`)}
                />
              )}
              {form.open === `deldate-${d}` && (
                <div className="bill-wide">
                  <Preview
                    bills={changedBills(
                      billingSettingsOf(c),
                      {
                        billingDay: c.billingDay,
                        enteredDates: c.billDates.filter((x) => x !== d),
                      },
                      state.timeZone,
                      [d],
                    )}
                  />
                  <ConfirmDelete
                    question={`Delete the bill date ${longDate(d)}?`}
                    onYes={() => remove(`deldate-${d}`, `/connections/${c.id}/bill-dates/${d}`)}
                    onNo={() => form.close(`deldate-${d}`)}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="bill-buttons">
        {canDates && form.open !== 'adddate' && (
          <Button size="sm" data-focus="adddate" onClick={() => form.show('adddate')}>
            Add bill date
          </Button>
        )}
        {c.billDates.length > DATES_SHOWN && (
          <Button size="sm" variant="ghost" onClick={() => setAllDates((v) => !v)}>
            {allDates ? 'Show fewer' : `Show all ${c.billDates.length} dates`}
          </Button>
        )}
      </div>
      {form.open === 'adddate' && (
        <DateForm c={c} timeZone={state.timeZone} send={send} done={() => form.close('adddate')} />
      )}

      <h3 className="k2-h">Sanctioned load</h3>
      {c.sanctionedLoadKw === null ? (
        <p className="bill-unset">
          <b>Not set{c.sanctionedLoads.length > 0 ? ' for today' : ''}.</b> The bill then charges
          the measured demand, with no minimum from the sanctioned load.
        </p>
      ) : (
        <p className="bill-value">{kwText(c.sanctionedLoadKw)} today</p>
      )}
      <p className="k2-note">
        {state.connections.length === 1 ? (
          'This is also the contract maximum demand used by gauges, reports and demand alarms.'
        ) : (
          <>
            With several connections there is no single figure: gauges, reports and demand alarms
            use the contract maximum demand in <Link to="/setup/settings">Limits and targets</Link>.
          </>
        )}
      </p>
      {loads.length > 0 && (
        <ul className="bill-rows" aria-label={`Sanctioned loads of ${c.name}`}>
          {loads.map((l) => {
            const what = `${kwText(l.kw)} ${l.startDate ? `from ${longDate(l.startDate)}` : 'from the beginning'}`;
            return (
              <li key={l.id}>
                <span>{what}</span>
                {canManage && (
                  <span className="bill-acts">
                    <Button
                      size="sm"
                      data-focus={`load-${l.id}`}
                      aria-label={`Change sanctioned load ${what}`}
                      onClick={() => form.show(`load-${l.id}`)}
                    >
                      Change
                    </Button>
                    <Button
                      size="sm"
                      data-focus={`delload-${l.id}`}
                      aria-label={`Delete sanctioned load ${what}`}
                      onClick={() => form.show(`delload-${l.id}`)}
                    >
                      Delete
                    </Button>
                  </span>
                )}
                {form.open === `load-${l.id}` && (
                  <LoadForm c={c} load={l} send={send} done={() => form.close(`load-${l.id}`)} />
                )}
                {form.open === `delload-${l.id}` && (
                  <ConfirmDelete
                    question={`Delete the sanctioned load ${what}?`}
                    onYes={() =>
                      remove(
                        `delload-${l.id}`,
                        `/connections/${c.id}/sanctioned-loads/${l.id}`,
                        c.revision,
                      )
                    }
                    onNo={() => form.close(`delload-${l.id}`)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canManage && form.open !== 'addload' && (
        <Button size="sm" data-focus="addload" onClick={() => form.show('addload')}>
          Add sanctioned load
        </Button>
      )}
      {form.open === 'addload' && <LoadForm c={c} send={send} done={() => form.close('addload')} />}

      {canManage && state.connections.length > 1 && (
        <div className="bill-remove">
          {form.open === 'remove' ? (
            <ConfirmDelete
              question={`Delete ${c.name}? Its bill dates and sanctioned loads go with it. ${
                state.connections.length === 2
                  ? `The meters it had will then feed ${state.connections.find((x) => x.id !== c.id)!.name}.`
                  : 'The meters it had stay on no connection until you choose one for them.'
              }`}
              onYes={() => remove('remove', `/connections/${c.id}`, c.revision)}
              onNo={() => form.close('remove')}
            />
          ) : c.assignedDeviceIds.length > 0 ? (
            <>
              <Button size="sm" disabled>
                Delete {c.name}
              </Button>
              <p className="k2-note">
                It still has meters assigned ({c.assignedDeviceIds.map(meterName).join(', ')}). Take
                them off with Choose meters first.
              </p>
            </>
          ) : (
            <Button size="sm" data-focus="remove" onClick={() => form.show('remove')}>
              Delete {c.name}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
