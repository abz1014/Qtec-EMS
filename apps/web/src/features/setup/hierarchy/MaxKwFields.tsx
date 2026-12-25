import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ctVoltageKw,
  DEVICE_SETTING_MAX,
  type DeviceSettings,
  type DeviceSettingsUpdate,
} from '@qtech-ems/contracts';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Pill, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';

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

/** One decimal; a tiny value keeps two significant digits, so it never reads as 0. */
const kw = (n: number) =>
  n.toLocaleString(
    'en-US',
    n < 0.1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 },
  );

/** Rounded UP to one decimal, so a suggested limit is never below the calculated one. */
const roundUp = (n: number) => Math.ceil(n * 10) / 10;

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
export function MaxKwFields({ deviceId, name }: { deviceId: string; name: string }) {
  const qc = useQueryClient();
  const reason = useDisabledReason('devices.settings.write');
  const q = useQuery({
    queryKey: ['device-settings', deviceId] as const,
    queryFn: ({ signal }) => api.deviceSettings(deviceId, signal),
    retry: false,
    staleTime: 60_000,
  });
  // Only the boxes someone typed in; the others show the saved value.
  const [drafts, setDrafts] = useState<Partial<Record<Key, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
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
  // Warned, never refused: an entered Max kW below half of what CT and voltage allow (typed or saved).
  const shownMaxKw = parse(
    drafts.maxKw ?? (s.maxKw === null ? '' : String(s.maxKw)),
    DEVICE_SETTING_MAX.maxKw,
  );
  const tooLow = rounded !== null && typeof shownMaxKw === 'number' && shownMaxKw < derived! / 2;
  const limit = s.maxKwSource === 'derived' ? roundUp(s.effectiveMaxKw) : s.effectiveMaxKw;
  const readOnly = reason !== null;

  const send = async (body: DeviceSettingsUpdate, saved: readonly Key[]) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api.putDeviceSettings(deviceId, body);
      qc.setQueryData(['device-settings', deviceId], res);
      setDrafts((d) => {
        const next = { ...d };
        for (const k of saved) delete next[k];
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
      setError(errorText(e));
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
        Max kW used by the bad-reading check: {kw(limit)} kW ({SOURCE_TEXT[s.maxKwSource]}). A
        reading is held only when its jump is above this times the site tolerance.
      </p>
      <p className="q-hed-sub m-0">
        A change to Max kW, CT primary or line voltage counts only from the moment it is saved. It
        does not release readings already held.
      </p>
      {FIELDS.map(({ key, label, hint }) => (
        <Field key={key} label={label} hint={hint} error={errors[key]}>
          <TextInput
            inputMode="decimal"
            readOnly={readOnly}
            title={reason ?? undefined}
            value={drafts[key] ?? (s[key] === null ? '' : String(s[key]))}
            onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
          />
        </Field>
      ))}
      {tooLow && (
        <p className="m-0 text-sm text-warn-text">
          Max kW is less than half of what CT primary and line voltage allow ({kw(rounded)} kW).
          Real readings may be held.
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
        {done}
      </p>
      {error && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {error}
        </p>
      )}
    </form>
  );
}
