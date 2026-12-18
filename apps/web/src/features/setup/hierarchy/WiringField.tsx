import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { DEFAULT_WIRING, type Wiring } from '@qtech-ems/contracts';
import { useDisabledReason } from '@/app/auth';
import { Field, Select } from '@/design';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';

/**
 * Wiring of one meter (Trends T-1): three-wire (no neutral) or four-wire (the default). Trends hides the line-to-neutral
 * voltages and per-phase power of a three-wire meter. Saved at once, like the retirement date; engineers and admins
 * change it, everyone sees it.
 */
export function WiringField({ deviceId, name }: { deviceId: string; name: string }) {
  const qc = useQueryClient();
  const reason = useDisabledReason('devices.settings.write');
  const q = useQuery({
    queryKey: ['device-settings', deviceId] as const,
    queryFn: ({ signal }) => api.deviceSettings(deviceId, signal),
    retry: false,
    staleTime: 60_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // SQL Server cannot store the wiring: no field, so nobody gets an error for a setting that cannot be kept.
  if (q.data?.wiringSupported === false) return null;
  const value: Wiring = q.data?.wiring === 3 ? 3 : DEFAULT_WIRING;

  const change = async (next: Wiring) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api.putDeviceSettings(deviceId, { wiring: next });
      qc.setQueryData(['device-settings', deviceId], res);
      setDone(`Wiring of ${name} saved: ${next}-wire.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-1">
      <Field
        label="Wiring"
        hint="Three-wire meters have no neutral: Trends hides their line-to-neutral voltages and per-phase power."
      >
        <Select
          value={String(value)}
          disabled={busy || reason !== null || q.isPending}
          title={reason ?? undefined}
          onChange={(e) => void change(e.target.value === '3' ? 3 : 4)}
        >
          <option value="4">4-wire (with neutral)</option>
          <option value="3">3-wire (no neutral)</option>
        </Select>
      </Field>
      <p role="status" aria-live="polite" className="m-0 text-sm text-muted">
        {done}
      </p>
      {error && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {error}
        </p>
      )}
    </div>
  );
}
