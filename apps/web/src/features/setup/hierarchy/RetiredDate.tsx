import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDisabledReason } from '@/app/auth';
import { Button, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';
import { hierarchyKey } from '@/shared/hierarchy';

/** `YYYY-MM-DDTHH:mm` in the browser's local time, the value format of a datetime-local input. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * The retirement date of one retired meter (C-4, OD-05): a retired meter counts in totals only for time before it,
 * and one with no date is not counted at all. Everyone sees the date; an admin sets it (default: now) or clears it.
 */
export function RetiredDate({
  deviceId,
  name,
  retiredAt,
  siteId,
}: {
  deviceId: string;
  name: string;
  retiredAt: string | null | undefined;
  siteId: string;
}) {
  const qc = useQueryClient();
  const reason = useDisabledReason('devices.retirement.write');
  const [saved, setSaved] = useState<string | null>(retiredAt ?? null);
  const [value, setValue] = useState(() =>
    toLocalInput(retiredAt ? new Date(retiredAt) : new Date()),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.putDeviceRetirement(deviceId, next);
      setSaved(res.retiredAt);
      await qc.invalidateQueries({ queryKey: hierarchyKey(siteId) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const valid = value !== '' && !Number.isNaN(new Date(value).getTime());
  return (
    <div className="q-hed-retired-date">
      <span className="text-sm text-muted" data-testid={`retired-date-${deviceId}`}>
        {saved
          ? `Retired on ${new Date(saved).toLocaleString()}; counted in totals before this time.`
          : 'No retirement date: not counted in any total.'}
      </span>
      {reason === null && (
        <div className="flex flex-wrap items-center gap-2">
          <TextInput
            type="datetime-local"
            aria-label={`Retirement date of ${name}`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button
            size="sm"
            aria-label={`Save date for ${name}`}
            disabled={busy || !valid}
            onClick={() => void send(new Date(value).toISOString())}
          >
            Save date
          </Button>
          {saved && (
            <Button
              size="sm"
              aria-label={`Clear retirement date of ${name}`}
              disabled={busy}
              onClick={() => void send(null)}
            >
              Clear
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {error}
        </p>
      )}
    </div>
  );
}
