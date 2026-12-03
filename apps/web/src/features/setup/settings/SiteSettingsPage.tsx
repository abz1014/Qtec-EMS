import {
  EMISSION_FACTOR_MAX,
  MDI_MAX_KW,
  type SiteSettings,
  type SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Panel, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { fmtWhen } from '@/features/account/AccountPage';
import { api } from '@/shared/api/client';
import { useActiveSite } from '@/shared/site';
import '../setup.css';

const settingsKey = (siteId: string) => ['settings', 'site', siteId] as const;

/** Blank means "not set" (null); otherwise a positive number up to `max`. */
function parse(text: string, max: number): { value: number | null; error?: string } {
  const t = text.trim();
  if (t === '') return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0)
    return { value: null, error: 'Enter a number above 0, or leave blank' };
  if (n > max) return { value: null, error: `Must be at most ${max}` };
  return { value: n };
}

const show = (n: number | null) => (n === null ? '' : String(n));

function SettingsForm({ data }: { data: SiteSettings }) {
  const qc = useQueryClient();
  const reason = useDisabledReason('settings.write');
  const [mdi, setMdi] = useState(show(data.contractMdiKw));
  const [ef, setEf] = useState(show(data.emissionFactorKgPerKwh));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const pm = parse(mdi, MDI_MAX_KW);
  const pe = parse(ef, EMISSION_FACTOR_MAX);
  const dirty = pm.value !== data.contractMdiKw || pe.value !== data.emissionFactorKgPerKwh;
  const invalid = !!pm.error || !!pe.error;

  const m = useMutation({
    mutationFn: (body: SiteSettingsUpdate) => api.putSiteSettings(data.siteId, body),
    onSuccess: (res) => {
      qc.setQueryData(settingsKey(data.siteId), res);
      setMsg({ ok: true, text: 'Settings saved.' });
    },
    onError: (e) => setMsg({ ok: false, text: errorText(e) }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (reason || invalid || !dirty) return;
    m.mutate({ contractMdiKw: pm.value, emissionFactorKgPerKwh: pe.value });
  };
  const saveReason =
    reason ?? (invalid ? 'Fix the highlighted fields first' : !dirty ? 'No changes to save' : null);

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {reason && (
        <p role="status" className="q-hed-readonly m-0">
          <b>{reason}.</b> You can read the values but not edit them.
        </p>
      )}
      <Field
        label="Contract maximum demand (kW)"
        hint="The demand your utility contract allows. The Plant Summary gauges compare against it."
        error={pm.error}
      >
        <TextInput
          inputMode="decimal"
          value={mdi}
          readOnly={!!reason}
          onChange={(e) => setMdi(e.target.value)}
          placeholder="Not set"
        />
      </Field>
      <Field
        label="Emission factor (kg CO2 per kWh)"
        hint="Used to convert energy to carbon emissions."
        error={pe.error}
      >
        <TextInput
          inputMode="decimal"
          value={ef}
          readOnly={!!reason}
          onChange={(e) => setEf(e.target.value)}
          placeholder="Not set"
        />
      </Field>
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
        {data.updatedAt && (
          <span className="text-sm text-muted">Last changed {fmtWhen(data.updatedAt)}</span>
        )}
      </div>
    </form>
  );
}

export function SiteSettingsPage() {
  const { site, siteId, isLoading } = useActiveSite();
  const q = useQuery({
    queryKey: settingsKey(siteId ?? ''),
    queryFn: ({ signal }) => api.siteSettings(siteId!, signal),
    enabled: !!siteId,
  });
  return (
    <div className="mx-auto grid max-w-2xl gap-4 pt-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Site settings</h1>
        {site && <span className="text-sm text-muted">{site.name}</span>}
      </div>
      <Panel>
        {(isLoading || q.isLoading) && <Skeleton height={120} />}
        {q.isError && (
          <p role="alert" className="m-0 text-sm text-bad-text">
            Could not load the settings.
          </p>
        )}
        {q.data && <SettingsForm data={q.data} />}
      </Panel>
    </div>
  );
}
