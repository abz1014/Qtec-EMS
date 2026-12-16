import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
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
  supported = true,
  siteId,
}: {
  deviceId: string;
  name: string;
  retiredAt: string | null | undefined;
  /** False when the server keeps no dates (SQL Server, frozen at version 15): the date form is hidden. */
  supported?: boolean;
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
  const [done, setDone] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState(0);
  // The Clear button disappears once the date is cleared; keyboard focus moves to the date box instead of the page.
  useEffect(() => {
    if (refocus > 0) box.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [refocus]);

  const send = async (next: string | null) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api.putDeviceRetirement(deviceId, next);
      setSaved(res.retiredAt);
      setDone(res.retiredAt ? 'Retirement date saved.' : 'Retirement date cleared.');
      if (res.retiredAt === null) setRefocus((n) => n + 1);
      await qc.invalidateQueries({ queryKey: hierarchyKey(siteId) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const valid = value !== '' && !Number.isNaN(new Date(value).getTime());
  return (
    <div className="q-hed-retired-date" ref={box}>
      <span className="text-sm text-muted" data-testid={`retired-date-${deviceId}`}>
        {saved
          ? `Retired on ${new Date(saved).toLocaleString()}; counted in totals before this time.`
          : 'No retirement date: not counted in any total.'}
      </span>
      {supported && reason === null && (
        <div className="flex flex-wrap items-center gap-2">
          <TextInput
            type="datetime-local"
            aria-label={`Retirement date of ${name}`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <span className="text-sm text-muted" data-testid={`retired-zone-${deviceId}`}>
            Time zone: {zone}
          </span>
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
      <p
        role="status"
        aria-live="polite"
        className="m-0 text-sm text-muted"
        data-testid={`retired-status-${deviceId}`}
      >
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
