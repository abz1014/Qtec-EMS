import { PageHead } from '@/features/setup/v2/PageHead';
import {
  DEFAULT_NOT_SET_TEXT,
  DEMAND_INTERVALS,
  ENERGY_GUARD_TOLERANCE_DEFAULT,
  DEMAND_METHODS,
  inactiveWarnings,
  limitPairErrors,
  type DemandIntervalMin,
  type DemandMethod,
  type SiteSettings,
  type SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Panel, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useBilling } from '@/features/setup/v2/bill/useBilling';
import { api, ApiError, NoNetworkError } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import '../setup.css';
import { changesOf, edits, intervalOf, methodOf, parse, show, start, type Sent } from './edits';
import { FIELDS, GROUPS, type FieldName, type LimitField } from './fields';

const NO_ANSWER =
  'The database did not answer. Your change may or may not have been saved. Reload the page and check before you try again.';

const settingsKey = (siteId: string) => ['site-settings', siteId] as const;

/** What an empty field means, under the field. */
function hintOf(f: LimitField, text: string): string | undefined {
  const unset =
    text.trim() === '' && f.fallback !== undefined
      ? `Using ${f.fallback}${f.unit ? ` ${f.unit}` : ''} (${DEFAULT_NOT_SET_TEXT}).`
      : undefined;
  return [unset, f.hint].filter(Boolean).join(' ') || undefined;
}

/** SQL Server has no bad-reading guard, so its tolerance is not offered there. */
const shown = (f: LimitField, data: SiteSettings) =>
  f.name !== 'energyGuardTolerance' || data.energyGuardSupported !== false;

/** The stored tolerance as a message names it. */
const storedTolerance = (s: SiteSettings) =>
  s.energyGuardTolerance ?? `not set (${ENERGY_GUARD_TOLERANCE_DEFAULT} is used)`;

function SettingsForm({ data }: { data: SiteSettings }) {
  const qc = useQueryClient();
  // with one utility connection the contract demand is its sanctioned load, typed on the bill page
  const fromBill = useBilling(data.siteId).data?.connections.length === 1;
  const reason = useDisabledReason('limits.write');
  // Only what the person did is kept here (see `edits.ts`). Every other box shows the stored value, also after a
  // reload, and is never sent: a number another administrator saved meanwhile is not written back.
  const [state, dispatch] = useReducer(edits, data, start);
  const { typed } = state;
  useEffect(() => dispatch({ do: 'read', data }), [data]);
  // the demand calculation is not a limit: it stays with the roles that could change it before
  const demandReason = useDisabledReason('settings.write');
  const interval = state.interval?.value ?? intervalOf(data);
  const method = state.method?.value ?? methodOf(data);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; focus?: boolean } | null>(null);
  // a value that lives on the bill page is shown as it is now, and never sent from here
  const onBillPage = (name: FieldName) => fromBill && name === 'contractMdiKw';
  const shownText = (name: FieldName) =>
    (onBillPage(name) ? undefined : typed[name]?.value) ?? show(data[name]);
  const parsed = FIELDS.map((f) => ({ f, ...parse(shownText(f.name), f) }));
  const changes = changesOf(state, data, fromBill);
  const dirty = Object.keys(changes).length > 0;
  // the server refuses these too; here each is shown under the box that was changed
  const pairs = limitPairErrors(data, changes);
  const pairError = (name: FieldName): string | undefined =>
    pairs.find((e) => name === (e.warn in changes ? e.warn : e.alarm))?.text;
  const invalid = parsed.some((p) => !!p.error) || pairs.length > 0;
  // the values that would be in use; a pair the save refuses is already marked on its box
  const inactive = inactiveWarnings(
    Object.fromEntries(parsed.map((p) => [p.f.name, p.error ? data[p.f.name] : p.value])),
  ).filter((w) => !pairs.some((e) => e.warn === w.warn));

  // set at once, while the pending state of the mutation reaches the screen a moment later
  const saving = useRef(false);
  // a refused tolerance was part of a save with other boxes, which are still to be stored
  const toleranceLeft = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (msg?.focus) alert.current?.focus();
  }, [msg]);
  const m = useMutation({
    onSettled: () => {
      saving.current = false;
    },
    // `sent`: what the boxes held when Save was pressed
    mutationFn: ({ body }: { body: SiteSettingsUpdate; sent: Sent }) =>
      api.putSiteSettings(data.siteId, body),
    onSuccess: (res, { sent }) => {
      dispatch({ do: 'saved', res, sent });
      // a read that started before the save would bring the old values back
      void qc.cancelQueries({ queryKey: settingsKey(data.siteId) }, { revert: false });
      qc.setQueryData(settingsKey(data.siteId), res);
      const left = toleranceLeft.current && !('energyGuardTolerance' in sent.body);
      toleranceLeft.current = false;
      setMsg({
        ok: true,
        text: left
          ? `Settings saved. The tolerance was not changed; ${storedTolerance(res)} is stored.`
          : 'Settings saved.',
      });
    },
    // only a 4xx says that nothing was saved
    onError: async (e, { body, sent }) => {
      let text = e instanceof ApiError && e.status < 500 ? errorText(e) : NO_ANSWER;
      // with no network the save was probably not sent: the words for that, not the ones for a lost answer
      if (e instanceof NoNetworkError) text = e.message;
      let told: SiteSettings | undefined;
      if (e instanceof ApiError && e.status === 409 && 'energyGuardTolerance' in body) {
        // read directly: a query waits while the browser says it is offline, and "Saving..." would stay
        const now = await api.siteSettings(data.siteId).catch(() => undefined);
        // The API gives this refusal no code. With the tolerance still what the change was made from, something
        // else was refused (the contract demand), and its own words stay.
        if (now && now.energyGuardTolerance !== body.energyGuardToleranceWas) {
          told = now;
          text = `${text.replace(/ Reload the page.*$/, '')} Stored now: ${storedTolerance(now)}, and the box shows it. Type your tolerance again if you still want to change it.`;
          toleranceLeft.current = Object.keys(body).some((k) => !k.startsWith('energyGuard'));
        }
      }
      dispatch({ do: 'failed', sent, told });
      if (told) {
        void qc.cancelQueries({ queryKey: settingsKey(data.siteId) }, { revert: false });
        qc.setQueryData(settingsKey(data.siteId), told);
      }
      setMsg({ ok: false, text, focus: !!told });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // a press that sends nothing (Enter held down) leaves the message on the screen
    if (saving.current || demandReason || invalid || !dirty) return;
    setMsg(null);
    saving.current = true;
    dispatch({ do: 'save' });
    m.mutate({
      body: changes,
      sent: { typed, interval: state.interval?.value, method: state.method?.value, body: changes },
    });
  };
  // without the limits permission only the demand calculation can have changed
  const saveReason =
    (demandReason ? reason : null) ??
    (invalid ? 'Fix the highlighted fields first' : !dirty ? 'No changes to save' : null);

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {reason && (
        <p role="status" className="q-hed-readonly m-0">
          <b>{reason}.</b>{' '}
          {demandReason
            ? 'You can read the values but not edit them.'
            : 'You can read the limits but not edit them. You can change the demand calculation.'}
        </p>
      )}
      <p className="m-0 text-sm text-muted">
        Readings are compared against these numbers. A value that comes from the meter itself wins,
        and so does a number typed into an alarm rule. Otherwise the value here is used, and an
        empty field means the built-in default. Alarms pick up a change within 5 minutes. The demand
        gauge on Site Now (85 % and 90 %) and the voltage THD line on its chart (8 %) do not follow
        the values here yet.
      </p>
      {GROUPS.map((g) => (
        <fieldset key={g.title} className="m-0 grid min-w-0 gap-3 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-semibold">{g.title}</legend>
          {g.fields
            .filter((f) => shown(f, data))
            .map((f) => (
              <Field
                key={f.name}
                label={f.label}
                hint={hintOf(f, shownText(f.name))}
                error={parse(shownText(f.name), f).error ?? pairError(f.name)}
              >
                <TextInput
                  inputMode="decimal"
                  value={shownText(f.name)}
                  readOnly={!!reason || (fromBill && f.name === 'contractMdiKw')}
                  onChange={(e) => dispatch({ do: 'type', name: f.name, text: e.target.value })}
                  placeholder="Not set"
                />
              </Field>
            ))}
          {fromBill && g.fields.some((f) => f.name === 'contractMdiKw') && (
            <p className="m-0 text-sm text-muted">
              The contract maximum demand is the sanctioned load of the utility connection.{' '}
              {reason ? 'An administrator changes it' : 'Change it'} on the{' '}
              <Link className="underline" to="/setup/utility-connection">
                Utility connection (bill)
              </Link>{' '}
              page.
            </p>
          )}
          {inactive
            .filter((w) => g.fields.some((f) => f.name === w.warn))
            .map((w) => (
              <p key={w.warn} role="status" className="m-0 text-sm text-warn-text">
                {w.text}
              </p>
            ))}
        </fieldset>
      ))}
      <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-sm font-semibold">Demand calculation</legend>
        <Field
          label="Demand interval"
          hint="Set it to match the utility meter's programming or the bill. The default is 30 minutes. Not used by the screens, reports, cost or alarms yet; they switch in the next update."
        >
          <select
            className="q-input"
            value={interval}
            disabled={!!demandReason}
            onChange={(e) =>
              dispatch({ do: 'interval', value: Number(e.target.value) as DemandIntervalMin })
            }
          >
            {DEMAND_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {i} minutes
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Demand method"
          hint="Fixed blocks start on the clock (00:00, 00:30, ...); sliding looks at the last interval every minute. Not used by the screens, reports, cost or alarms yet; they switch in the next update."
        >
          <select
            className="q-input"
            value={method}
            disabled={!!demandReason}
            onChange={(e) => dispatch({ do: 'method', value: e.target.value as DemandMethod })}
          >
            {DEMAND_METHODS.map((x) => (
              <option key={x} value={x}>
                {x === 'fixed' ? 'Fixed blocks' : 'Sliding'}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>
      {msg && (
        <p
          ref={alert}
          tabIndex={-1}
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
          disabled={m.isPending}
          disabledReason={saveReason ?? undefined}
        >
          {m.isPending ? 'Saving...' : 'Save settings'}
        </Button>
      </div>
    </form>
  );
}

export function SiteSettingsPage({ v2 = false }: { v2?: boolean } = {}) {
  const { site, siteId, isLoading } = useActiveSite();
  const q = useSiteSettings(siteId);
  return (
    <div
      className={
        v2
          ? 'grid grid-cols-[minmax(0,1fr)] gap-4'
          : 'grid max-w-2xl grid-cols-[minmax(0,1fr)] gap-4 pt-4'
      }
    >
      <PageHead
        v2={v2}
        title="Limits and targets"
        legacyRow="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        extra={site && <span className="text-sm text-muted">{site.name}</span>}
      />
      <Panel>
        {(isLoading || q.isLoading) && <Skeleton height={120} />}
        {q.isError && (
          <p role="alert" className="m-0 text-sm text-bad-text">
            Could not load the settings.
          </p>
        )}
        {q.data && <SettingsForm key={q.data.siteId} data={q.data} />}
      </Panel>
    </div>
  );
}
