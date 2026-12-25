import type { UtilityBillingResponse } from '@qtech-ems/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/app/auth';
import { Button, Field, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useDevices } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import '../tariff/setupCard.css';
import './bill.css';
import { ConnectionCard, retiredText } from './ConnectionCard';
import { BILLING_DAY_HINT, nameProblem, parseBillingDay } from './model';
import { EditForm } from './parts';
import { useBilling, useBillingWrite, useWriteProblem } from './useBilling';

function AddConnection({ siteId, first }: { siteId: string; first: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [day, setDay] = useState('');
  const write = useBillingWrite(siteId);
  const problem = useWriteProblem(siteId);
  const opener = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!open && back.current) opener.current?.focus();
    back.current = open;
  }, [open]);
  const d = parseBillingDay(day);
  const nameError = nameProblem(name);
  const close = () => {
    setOpen(false);
    setName('');
    setDay('');
  };
  if (!open)
    return (
      <p className="bill-add">
        <Button ref={opener} onClick={() => setOpen(true)}>
          {first ? 'Add a utility connection' : 'Add another utility connection'}
        </Button>
      </p>
    );
  return (
    <section className="k2-card" aria-labelledby="bill-add-h">
      <h2 id="bill-add-h" className="bill-name">
        New utility connection
      </h2>
      <p className="k2-note">
        Add one only for a separate bill from the utility. It has its own bill dates and sanctioned
        load and uses the same prices. With two or more, choose which main meters feed each.
      </p>
      <EditForm
        label="New utility connection"
        submitLabel="Add connection"
        blocked={nameError || d.error ? 'Give it a name first' : undefined}
        onCancel={close}
        onSubmit={async () => {
          try {
            await write.mutateAsync({
              method: 'POST',
              path: '/connections',
              body: { name: name.trim(), billingDay: d.value },
            });
          } catch (e) {
            return problem(e);
          }
          close();
          return null;
        }}
      >
        <div className="k2-grid">
          <Field label="Name" error={name ? nameError : undefined}>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Billing day (1 to 31)" hint={BILLING_DAY_HINT} error={d.error}>
            <TextInput inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} />
          </Field>
        </div>
      </EditForm>
    </section>
  );
}

function Connections({ state }: { state: UtilityBillingResponse }) {
  const { can } = useAuth();
  const canManage = can('billing.manage');
  const canDates = can('billing.dates.write');
  const devices = useDevices();
  const names = new Map((devices.data ?? []).map((d) => [d.id, d.name]));
  const meterName = (id: string) => names.get(id) ?? id;
  // meters that belong to no bill: a utility one (retired ones too), or a stored one that no longer counts
  const stored = new Set(state.connections.flatMap((c) => c.assignedDeviceIds));
  const loose = state.incomers.some(
    (i) => i.connectionId === null && (i.assignable || stored.has(i.deviceId)),
  );
  const looseRetired = state.incomers.filter(
    (i) => i.assignable && i.connectionId === null && i.retiredAt,
  );
  const several = state.connections.length > 1;
  // a stored meter that may not stay (moved, or on another supply) must be removable with one connection too
  const stuck = state.incomers.some((i) => !i.assignable && stored.has(i.deviceId));
  const otherSupply = state.incomers.filter((i) => i.supplyType !== 'utility');
  return (
    <>
      {!canManage && (
        <p className="k2-readonly" role="note">
          {canDates
            ? 'You can change bill dates. Connections, meters and sanctioned load are read only: only administrators can change them.'
            : 'Read only. Engineers can change bill dates; only administrators can change connections, meters and sanctioned load.'}
        </p>
      )}
      {!state.incomers.some((i) => i.assignable) && (
        <p className="bill-warn">
          This site has no main meter yet, so no bill has any energy. Mark the incomer meter in the{' '}
          <Link to="/setup/hierarchy">Hierarchy</Link>.
        </p>
      )}
      {state.warnings.length > 0 && (
        <ul className="bill-warn" aria-label="Warnings">
          {state.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {several && <p className="k2-note">All connections use the same prices (the tariff).</p>}
      {several && looseRetired.length > 0 && (
        <p className="bill-warn">
          Retired meters on no connection, so earlier bills leave them out:{' '}
          {looseRetired
            .map((i) => `${meterName(i.deviceId)}${retiredText(i, state.timeZone)}`)
            .join(', ')}
          .
        </p>
      )}
      {state.connections.map((c) => (
        <ConnectionCard
          key={c.id}
          state={state}
          connection={c}
          canManage={canManage}
          canDates={canDates}
          assign={several || loose || stuck}
          meterName={meterName}
        />
      ))}
      {otherSupply.length > 0 && (
        <p className="k2-note">
          Generator and solar meters are never part of a bill:{' '}
          {otherSupply.map((i) => meterName(i.deviceId)).join(', ')}.
        </p>
      )}
      {canManage && <AddConnection siteId={state.siteId} first={state.connections.length === 0} />}
    </>
  );
}

/** Setup > Utility connection (bill), F-4: which meters feed each bill, its dates and its sanctioned load. */
export function BillPage() {
  const { site, siteId } = useActiveSite();
  const q = useBilling(siteId);
  return (
    <div className="k2-page">
      <section className="k2-card" aria-labelledby="bill-h">
        <div className="k2-head">
          <h1 id="bill-h" className="k2-title">
            Utility connection (bill)
          </h1>
          {site && <span className="k2-note">{site.name}</span>}
        </div>
        <p className="k2-sub">
          One entry for each electricity bill the site receives. Separate bills are never added
          together.
        </p>
        <p className="k2-note">
          Cost and demand figures do not use these settings yet: they still follow the calendar
          month.
        </p>
      </section>
      {q.isError ? (
        <p role="alert" className="bill-warn">
          Could not load the bill settings. {errorText(q.error)}
        </p>
      ) : !q.data ? (
        <Skeleton height={200} />
      ) : (
        <Connections key={q.data.siteId} state={q.data} />
      )}
    </div>
  );
}
