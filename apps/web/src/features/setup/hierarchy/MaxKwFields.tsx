import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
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
    hint: 'A changed Max kW counts only from the moment it is saved.',
  },
  { key: 'ctPrimaryA', label: 'CT primary (A)', hint: undefined },
  { key: 'lineVoltageV', label: 'Line voltage, line to line (V)', hint: undefined },
] as const;
type Key = (typeof FIELDS)[number]['key'];

const kw = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

/** Blank clears; a plain positive decimal within the bound sets; anything else is a typing error. */
function parse(text: string, max: number): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  const n = /^(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : Number.NaN;
  return n > 0 && n <= max ? n : undefined;
}

const SOURCE_TEXT: Record<DeviceSettings['maxKwSource'], string> = {
  entered: 'the entered Max kW',
  ct_voltage: 'from CT primary and line voltage',
  default: 'the default, nothing entered',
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
  // Whole kW, as the owner's example (554 kW); never rounded down to 0.
  const suggestion = derived === null ? null : Math.max(1, Math.round(derived));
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
      setDone(`Max kW settings of ${name} saved.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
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
    <form className="grid gap-2" onSubmit={submit} noValidate aria-label={`Max kW of ${name}`}>
      {s.maxKw === null && (
        <div>
          <Pill tone="warn" shape>
            Max kW not set
          </Pill>
        </div>
      )}
      <p className="q-hed-sub m-0">
        Limit for the bad-reading check: {kw(s.effectiveMaxKw)} kW ({SOURCE_TEXT[s.maxKwSource]}).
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
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="submit" disabled={busy} disabledReason={reason ?? undefined}>
          Save Max kW settings
        </Button>
        {suggestion !== null && suggestion !== s.maxKw && !readOnly && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void send({ maxKw: suggestion }, ['maxKw'])}
          >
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
