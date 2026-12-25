import { PageHead } from '@/features/setup/v2/PageHead';
import {
  DEFAULT_DEMAND_SETUP,
  DEFAULT_NOT_SET_TEXT,
  DEMAND_INTERVALS,
  DEMAND_METHODS,
  inactiveWarnings,
  limitPairErrors,
  type DemandIntervalMin,
  type DemandMethod,
  type SiteSettings,
  type SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Panel, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { useBilling } from '@/features/setup/v2/bill/useBilling';
import { api, ApiError } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import '../setup.css';
import { FIELDS, GROUPS, type FieldName, type LimitField } from './fields';

const NO_ANSWER =
  'The database did not answer. Your change may or may not have been saved. Reload the page and check before you try again.';

const settingsKey = (siteId: string) => ['site-settings', siteId] as const;

/** Blank means "not set" (null); otherwise a positive number within the field's bounds. */
function parse(text: string, f: LimitField): { value: number | null; error?: string } {
  const t = text.trim();
  if (t === '') return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0)
    return { value: null, error: 'Enter a number above 0, or leave blank' };
  if (f.min !== undefined && n < f.min) return { value: null, error: `Must be at least ${f.min}` };
  if (n > f.max) return { value: null, error: `Must be at most ${f.max}` };
  return { value: n };
}

const show = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

/** What an empty field means, under the field. */
function hintOf(f: LimitField, text: string): string | undefined {
  const unset =
    text.trim() === '' && f.fallback !== undefined
      ? `Using ${f.fallback}${f.unit ? ` ${f.unit}` : ''} (${DEFAULT_NOT_SET_TEXT}).`
      : undefined;
  return [unset, f.hint].filter(Boolean).join(' ') || undefined;
}

/** Something the person typed or chose, and the stored value they changed it from. */
interface Edit<V, F = V> {
  value: V;
  from: F;
}
/**
 * The edit after the person typed or chose `value`. `from` stays what it was when this change began; putting back the
 * value stored now ends the change, so the box follows the stored value again. Not when something else has been stored
 * since it began: the person may only be passing that value on the way to another, and `from` must stay. While a save
 * runs nothing is ended: what counts as stored is about to change.
 */
function nextEdit<V, F>(
  prev: Edit<V, F> | undefined,
  value: V,
  stored: F,
  same: V,
  saving: boolean,
): Edit<V, F> | undefined {
  if (!saving && value === same && (!prev || prev.from === stored)) return undefined;
  return { value, from: prev ? prev.from : stored };
}
/**
 * The edits left after a save: the saved ones are done, and one typed or chosen while the save ran stays, now as a
 * change from the saved value.
 */
function afterSave<V, F>(edit: Edit<V, F> | undefined, sent: V | undefined, saved: F) {
  return !edit || edit.value === sent ? undefined : { value: edit.value, from: saved };
}

/** SQL Server has no bad-reading guard, so its tolerance is not offered there. */
const shown = (f: LimitField, data: SiteSettings) =>
  f.name !== 'energyGuardTolerance' || data.energyGuardSupported !== false;

interface Sent {
  typed: Partial<Record<FieldName, Edit<string, number | null>>>;
  interval?: DemandIntervalMin;
  method?: DemandMethod;
}

function SettingsForm({ data }: { data: SiteSettings }) {
  const qc = useQueryClient();
  // with one utility connection the contract demand is its sanctioned load, typed on the bill page
  const fromBill = useBilling(data.siteId).data?.connections.length === 1;
  const reason = useDisabledReason('limits.write');
  // Only what the person changed is kept here. Every other box shows the stored value, also after a reload, and is
  // never sent: a number another administrator saved meanwhile is not written back.
  const [typed, setTyped] = useState<Partial<Record<FieldName, Edit<string, number | null>>>>({});
  const stored = (name: FieldName) => data[name] ?? null;
  // the demand calculation is not a limit: it stays with the roles that could change it before
  const demandReason = useDisabledReason('settings.write');
  const intervalNow = data.demandIntervalMin ?? DEFAULT_DEMAND_SETUP.intervalMin;
  const methodNow = data.demandMethod ?? DEFAULT_DEMAND_SETUP.method;
  const [intervalEdit, setIntervalEdit] = useState<Edit<DemandIntervalMin>>();
  const [methodEdit, setMethodEdit] = useState<Edit<DemandMethod>>();
  const interval = intervalEdit?.value ?? intervalNow;
  const method = methodEdit?.value ?? methodNow;
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // a value that lives on the bill page is shown as it is now, and never sent from here
  const onBillPage = (name: FieldName) => fromBill && name === 'contractMdiKw';
  const shownText = (name: FieldName) =>
    (onBillPage(name) ? undefined : typed[name]?.value) ?? show(data[name]);
  const parsed = FIELDS.map((f) => ({ f, ...parse(shownText(f.name), f) }));
  // only the changed fields are sent, so the audit log names exactly what changed
  const changes: SiteSettingsUpdate = {
    ...Object.fromEntries(
      parsed
        .filter((p) => {
          const e = onBillPage(p.f.name) ? undefined : typed[p.f.name];
          return e && !p.error && p.value !== stored(p.f.name);
        })
        .map((p) => [p.f.name, p.value]),
    ),
    ...(interval !== intervalNow ? { demandIntervalMin: interval } : {}),
    ...(method !== methodNow ? { demandMethod: method } : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const tolerance = typed.energyGuardTolerance;
  if (changes.energyGuardTolerance !== undefined && tolerance)
    changes.energyGuardToleranceWas = tolerance.from;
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
  /**
   * Ends the edits that are no change: a number equal to the one it was changed from, or to the one stored now, would
   * later be written over a newer one. The tolerance is checked against the first only: the server refuses it when it
   * was changed from an old value. A box that cannot be read keeps what is in it.
   */
  const settle = () => {
    if (saving.current) return;
    setTyped((t) =>
      Object.fromEntries(
        FIELDS.flatMap((f) => {
          const e = t[f.name];
          if (!e) return [];
          const p = parse(e.value, f);
          const done =
            !p.error &&
            (p.value === e.from ||
              (f.name !== 'energyGuardTolerance' && p.value === stored(f.name)));
          return done ? [] : [[f.name, e]];
        }),
      ),
    );
    setIntervalEdit((c) => (c?.value === intervalNow ? undefined : c));
    setMethodEdit((c) => (c?.value === methodNow ? undefined : c));
  };
  // when the stored values change, not while typing
  useEffect(settle, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    onSettled: () => {
      saving.current = false;
    },
    // `sent`: what the boxes held when Save was pressed
    mutationFn: ({ body }: { body: SiteSettingsUpdate; sent: Sent }) =>
      api.putSiteSettings(data.siteId, body),
    onSuccess: (res, { sent }) => {
      setTyped((t) =>
        Object.fromEntries(
          FIELDS.flatMap(({ name }) => {
            const left = afterSave(t[name], sent.typed[name]?.value, res[name] ?? null);
            return left ? [[name, left]] : [];
          }),
        ),
      );
      setIntervalEdit((e) => afterSave(e, sent.interval, res.demandIntervalMin));
      setMethodEdit((e) => afterSave(e, sent.method, res.demandMethod));
      // a read that started before the save would bring the old values back
      void qc.cancelQueries({ queryKey: settingsKey(data.siteId) }, { revert: false });
      qc.setQueryData(settingsKey(data.siteId), res);
      setMsg({ ok: true, text: 'Settings saved.' });
    },
    // only a 4xx says that nothing was saved
    onError: (e) => {
      // what was put back to the stored value while the save ran is no change
      saving.current = false;
      settle();
      setMsg({
        ok: false,
        text: e instanceof ApiError && e.status < 500 ? errorText(e) : NO_ANSWER,
      });
    },
  });
  const type = (name: FieldName, value: string) =>
    setTyped((t) => {
      const next = nextEdit(t[name], value, stored(name), show(data[name]), saving.current);
      const rest = { ...t };
      delete rest[name];
      return next ? { ...rest, [name]: next } : rest;
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (saving.current || demandReason || invalid || !dirty) return;
    saving.current = true;
    m.mutate({
      body: changes,
      sent: { typed, interval: intervalEdit?.value, method: methodEdit?.value },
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
                  onChange={(e) => type(f.name, e.target.value)}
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
            onChange={(e) => {
              const v = Number(e.target.value) as DemandIntervalMin;
              setIntervalEdit(nextEdit(intervalEdit, v, intervalNow, intervalNow, saving.current));
            }}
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
            onChange={(e) => {
              const v = e.target.value as DemandMethod;
              setMethodEdit(nextEdit(methodEdit, v, methodNow, methodNow, saving.current));
            }}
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
