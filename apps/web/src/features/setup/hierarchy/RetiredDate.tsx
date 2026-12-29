import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { zonedParts, zonedToInstant } from '@qtech-ems/contracts';
import { useDisabledReason } from '@/app/auth';
import { Button, Dialog, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';
import { hierarchyKey } from '@/shared/hierarchy';
import { SITE_TZ } from '@/shared/lib/time';
import { useSites } from '@/shared/site/useSite';

/** `YYYY-MM-DDTHH:mm` on the clock of `tz`, the value format of a datetime-local input. */
export function toSiteInput(d: Date, tz: string): string {
  const p = zonedParts(d.getTime(), tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${two(p.m)}-${two(p.d)}T${two(p.h)}:${two(p.min)}`;
}

/** The instant a datetime-local value names on the clock of `tz`; null when the box is empty or incomplete. */
export function fromSiteInput(value: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, min] = m.slice(1).map(Number) as [number, number, number, number, number];
  return new Date(zonedToInstant(y, mo, d, h * 60 + min, tz));
}

/**
 * The retirement date of one retired meter (C-4, OD-05): a retired meter counts in totals only for time before it,
 * and one with no date is not counted at all. Everyone sees the date; an admin sets or clears it. The date is read
 * and written on the site's clock, not the browser's (owner answer 90).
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
  const sites = useSites();
  const zone =
    (Array.isArray(sites.data) ? sites.data : []).find((s) => s.id === siteId)?.timezone ?? SITE_TZ;
  const editable = supported && reason === null;
  const [saved, setSaved] = useState<string | null>(retiredAt ?? null);
  // a date changed elsewhere arrives with the next reload of the page
  useEffect(() => setSaved(retiredAt ?? null), [retiredAt]);
  /** Text the admin typed or picked; null = untouched, so the box shows the saved date, or nothing. */
  const [typed, setTyped] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState(0);
  // After Save or Clear (the Clear button disappears, and the page re-renders) keyboard focus goes to the date box, not to the page.
  useEffect(() => {
    if (refocus > 0) box.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [refocus]);

  const asked = editable && saved === null;
  const suggestion = useQuery({
    queryKey: ['retirement-suggestion', deviceId],
    queryFn: ({ signal }) => api.getDeviceRetirement(deviceId, signal),
    enabled: asked,
  });
  const lastGood = suggestion.data?.lastGoodAt;

  const send = async (next: string | null) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await api.putDeviceRetirement(deviceId, next);
      setSaved(res.retiredAt);
      setTyped(null);
      setDone(res.retiredAt ? 'Retirement date saved.' : 'Retirement date cleared.');
      setRefocus((n) => n + 1);
      await qc.invalidateQueries({ queryKey: hierarchyKey(siteId) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // the month as a word, so day and month cannot be read the wrong way round
  const show = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      timeZone: zone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const savedText = saved ? toSiteInput(new Date(saved), zone) : '';
  const value = typed ?? savedText;
  // nothing to save unless the box differs from the stored date
  const changed = typed !== null && typed !== savedText;
  const picked = fromSiteInput(value, zone);
  const future = picked !== null && picked.getTime() > Date.now();
  return (
    <div className="q-hed-retired-date" ref={box}>
      <span className="text-sm text-muted" data-testid={`retired-date-${deviceId}`}>
        {saved
          ? `Retired on ${show(saved)}; counted in totals before this time.`
          : 'No retirement date: not counted in any total.'}
      </span>
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <TextInput
            type="datetime-local"
            aria-label={`Retirement date of ${name}`}
            value={value}
            onChange={(e) => setTyped(e.target.value === savedText ? null : e.target.value)}
          />
          <span className="text-sm text-muted" data-testid={`retired-zone-${deviceId}`}>
            Time zone: {zone}
          </span>
          <Button
            size="sm"
            aria-label={`Save date for ${name}`}
            disabled={busy || !changed || picked === null || future}
            onClick={() => picked && void send(picked.toISOString())}
          >
            Save date
          </Button>
          <span className="text-sm text-muted">
            Saving changes past totals: this meter is counted up to this time.
          </span>
          {saved && (
            <Button
              size="sm"
              aria-label={`Clear retirement date of ${name}`}
              disabled={busy}
              onClick={() => setAsking(true)}
            >
              Clear
            </Button>
          )}
        </div>
      )}
      {asked && lastGood === null && (
        <p className="m-0 text-sm text-muted">No good reading found</p>
      )}
      {asked && suggestion.isError && (
        <p className="m-0 text-sm text-bad-text">Could not read the last good reading</p>
      )}
      {asked && lastGood && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span data-testid={`retired-suggestion-${deviceId}`}>
            Last good reading: {show(lastGood)}
          </span>
          <Button
            size="sm"
            aria-label={`Use this time: last good reading for ${name}`}
            onClick={() => setTyped(toSiteInput(new Date(lastGood), zone))}
          >
            Use this time
          </Button>
        </div>
      )}
      {future && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          A retirement date cannot be in the future.
        </p>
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
      <Dialog open={asking} title="Clear retirement date" onClose={() => setAsking(false)}>
        <p className="text-sm">
          Clear the retirement date of {name}? The meter will then not be counted in any total,
          including past periods.
        </p>
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setAsking(false);
              void send(null);
            }}
          >
            Clear date
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
