import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ctVoltageKw,
  DEVICE_SETTING_MAX,
  ENERGY_GUARD_TOLERANCE_DEFAULT,
  type DeviceSettings,
  type DeviceSettingsUpdate,
} from '@qtech-ems/contracts';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Pill, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { api } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/pageQueries';
import { useActiveSite } from '@/shared/site';

const FIELDS = [
  {
    key: 'maxKw',
    label: 'Max kW',
    hint: 'The most this meter could ever carry, not its normal load. The same number is used for kvar and kVA counters.',
  },
  { key: 'ctPrimaryA', label: 'CT primary (A)', hint: undefined },
  { key: 'lineVoltageV', label: 'Line voltage, line to line (V)', hint: undefined },
] as const;
type Key = (typeof FIELDS)[number]['key'];
/** What has been typed and not saved: only the boxes someone typed in. */
export type MaxKwDrafts = Partial<Record<Key, string>>;

/** One decimal; a tiny value keeps two significant digits, so it never reads as 0. */
const kw = (n: number) =>
  n.toLocaleString(
    'en-US',
    n < 0.1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 },
  );

/** Rounded UP to one decimal, so a suggested limit is never below the calculated one. */
const roundUp = (n: number) => Math.ceil(n * 10) / 10;

/** The tolerance in use; `undefined` while it has not been read, `null` when the site has none of its own. */
const toleranceNow = (t: number | null | undefined) => {
  if (t === undefined) return 'set on Limits and targets';
  return t === null ? `${ENERGY_GUARD_TOLERANCE_DEFAULT}, the default` : `${t}`;
};

/** Blank clears; a plain positive decimal within the bound sets; anything else is a typing error. */
function parse(text: string, max: number): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  const n = /^(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : Number.NaN;
  return n > 0 && n <= max ? n : undefined;
}

const SOURCE_TEXT: Record<DeviceSettings['maxKwSource'], string> = {
  entered: 'the entered Max kW',
  derived: 'from CT primary and line voltage',
  default: 'the default; enter both CT primary and line voltage to calculate it',
};

/**
 * The bad-reading guard settings of one meter (OD-01): Max kW, CT primary and line-to-line voltage. Saved with their
 * own button, apart from the tree. The CT and voltage result is only a suggestion: it is stored as Max kW only when
 * someone clicks it. Engineers and admins change them, everyone sees them.
 */
export function MaxKwFields({
  deviceId,
  name,
  drafts: kept,
  onDrafts,
}: {
  deviceId: string;
  name: string;
  /** Typed values held by the page, so they are still there after another meter was looked at. */
  drafts?: MaxKwDrafts;
  onDrafts?: (change: (d: MaxKwDrafts) => MaxKwDrafts) => void;
}) {
  const qc = useQueryClient();
  const reason = useDisabledReason('devices.settings.write');
  const tolerance = useSiteSettings(useActiveSite().siteId).data?.energyGuardTolerance;
  const q = useQuery({
    queryKey: ['device-settings', deviceId] as const,
    queryFn: ({ signal }) => api.deviceSettings(deviceId, signal),
    retry: false,
    staleTime: 60_000,
  });
  // The boxes nobody typed in show the saved value.
  const [own, setOwn] = useState<MaxKwDrafts>({});
  const drafts = kept ?? own;
  const setDrafts = onDrafts ?? setOwn;
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // the last save got no answer: the value may be stored, so "Not saved yet" must not stand over it
  const [lost, setLost] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [refocus, setRefocus] = useState(0);
  // The "Use" button goes away once its value is saved, so keyboard focus moves to the Max kW box.
  useEffect(() => {
    if (refocus > 0) form.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [refocus]);
  const s = q.data;
  // Not loaded (or not readable): no badge and no boxes, so nothing claims "not set" without knowing.
  if (!s) {
    return q.isError ? (
      <p role="alert" className="m-0 text-sm text-bad-text">
        {errorText(q.error)}
      </p>
    ) : null;
  }
  // SQL Server cannot store these settings.
  if (s.guardSettingsSupported === false) return null;

  const derived = ctVoltageKw(s.ctPrimaryA, s.lineVoltageV);
  // What the button shows, saves and leaves in the box. None when the API would refuse it.
  const rounded = derived === null ? null : roundUp(derived);
  const suggestion = rounded !== null && rounded <= DEVICE_SETTING_MAX.maxKw ? rounded : null;
  /** The typed value when it is a valid one (blank = cleared), else the saved one. */
  const typedOrSaved = (key: Key) => {
    const text = drafts[key];
    const v = text === undefined ? undefined : parse(text, DEVICE_SETTING_MAX[key]);
    return v === undefined ? s[key] : v;
  };
  // Warned, never refused: a Max kW below half of what CT and voltage allow.
  const allowed = ctVoltageKw(typedOrSaved('ctPrimaryA'), typedOrSaved('lineVoltageV'));
  const shownMaxKw = typedOrSaved('maxKw');
  const tooLow = allowed !== null && shownMaxKw !== null && shownMaxKw < allowed / 2;
  const unsaved = FIELDS.some(({ key }) => {
    const text = drafts[key];
    return text !== undefined && parse(text, DEVICE_SETTING_MAX[key]) !== s[key];
  });
  /** A box left holding the saved value is no longer a typed value. */
  const dropIfSaved = (key: Key) =>
    setDrafts((d) => {
      if (d[key] === undefined || parse(d[key], DEVICE_SETTING_MAX[key]) !== s[key]) return d;
      const next = { ...d };
      delete next[key];
      return next;
    });
  const limit = s.maxKwSource === 'derived' ? roundUp(s.effectiveMaxKw) : s.effectiveMaxKw;
  const readOnly = reason !== null;

  const send = async (body: DeviceSettingsUpdate, saved: readonly Key[]) => {
    setBusy(true);
    setError(null);
    setDone(null);
    setLost(false);
    try {
      const res = await api.putDeviceSettings(deviceId, body);
      qc.setQueryData(['device-settings', deviceId], res);
      setDrafts((d) => {
        const next = { ...d };
        // a box typed in again while the save was running keeps what was typed
        for (const k of saved) if (d[k] === drafts[k]) delete next[k];
        return next;
      });
      setErrors((e) => {
        const next = { ...e };
        for (const k of saved) delete next[k];
        return next;
      });
      setDone(`Max kW settings of ${name} saved.`);
      return true;
    } catch (e) {
      const unknown = lostAnswerText(e);
      setLost(unknown !== null);
      setError(unknown ?? `Not saved: ${errorText(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const applySuggestion = async (value: number) => {
    if (await send({ maxKw: value }, ['maxKw'])) setRefocus((n) => n + 1);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const body: DeviceSettingsUpdate = {};
    const bad: Partial<Record<Key, string>> = {};
    const typed: Key[] = [];
    for (const { key } of FIELDS) {
      const text = drafts[key];
      if (text === undefined) continue;
      const max = DEVICE_SETTING_MAX[key];
      const v = parse(text, max);
      if (v === undefined) {
        bad[key] = `Enter a number above 0, up to ${max.toLocaleString('en-US')}.`;
        continue;
      }
      typed.push(key);
      if (v !== s[key]) body[key] = v;
    }
    setErrors(bad);
    setDone(null);
    if (Object.keys(bad).length > 0 || Object.keys(body).length === 0) return;
    void send(body, typed);
  };

  return (
    <form
      ref={form}
      className="grid gap-2"
      onSubmit={submit}
      noValidate
      aria-label={`Max kW of ${name}`}
    >
      {s.maxKw === null && (
        <div>
          <Pill tone="warn" shape>
            Max kW not set
          </Pill>
        </div>
      )}
      <p className="q-hed-sub m-0">
        Max kW used by the bad-reading check: {kw(limit)} kW ({SOURCE_TEXT[s.maxKwSource]}). An
        energy jump is held for review only when it means more power than this number times the site
        tolerance ({toleranceNow(tolerance)}).
      </p>
      <p className="q-hed-sub m-0">
        A change to Max kW, CT primary or line voltage counts only from the moment it is saved.
        Readings already held stay held until an engineer or admin reviews them.
      </p>
      {FIELDS.map(({ key, label, hint }) => (
        <Field key={key} label={label} hint={hint} error={errors[key]}>
          <TextInput
            inputMode="decimal"
            readOnly={readOnly}
            title={reason ?? undefined}
            value={drafts[key] ?? (s[key] === null ? '' : String(s[key]))}
            onChange={(e) => {
              const text = e.target.value;
              setDone(null);
              setLost(false);
              setDrafts((d) => ({ ...d, [key]: text }));
            }}
            onBlur={() => {
              if (!busy) dropIfSaved(key);
            }}
          />
        </Field>
      ))}
      {tooLow && (
        <p role="status" className="m-0 text-sm text-warn-text">
          Max kW is less than half of what CT primary and line voltage allow ({kw(roundUp(allowed))}{' '}
          kW). Real readings may be held.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="submit" disabled={busy} disabledReason={reason ?? undefined}>
          Save Max kW settings
        </Button>
        {suggestion !== null && suggestion !== s.maxKw && !readOnly && (
          <Button size="sm" disabled={busy} onClick={() => void applySuggestion(suggestion)}>
            Use {kw(suggestion)} kW as Max kW
          </Button>
        )}
      </div>
      <p role="status" aria-live="polite" className="m-0 text-sm text-muted">
        {unsaved && !lost ? 'Not saved yet' : done}
      </p>
      {error && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {error}
        </p>
      )}
    </form>
  );
}
