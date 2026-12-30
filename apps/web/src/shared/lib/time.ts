import { siteParts } from '@qtech-ems/contracts';

export const SITE_TZ = 'Asia/Karachi';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/**
 * Site time (Asia/Karachi) formatters for chart axes, tooltips and labels. They use fixed-offset
 * arithmetic (UTC+5, no DST), so the result never depends on the browser's time zone.
 * `ms` is always a real epoch in milliseconds; never shift timestamps before formatting.
 */
export function fmtSiteTime(ms: number, withSeconds = false): string {
  const p = siteParts(ms);
  const min = Math.floor((((ms % 3_600_000) + 3_600_000) % 3_600_000) / 60_000);
  const sec = Math.floor((((ms % 60_000) + 60_000) % 60_000) / 1000);
  return `${p2(p.h)}:${p2(min)}${withSeconds ? `:${p2(sec)}` : ''}`;
}

/** "3 Dec" in site time. */
export function fmtSiteDay(ms: number): string {
  const p = siteParts(ms);
  return `${p.d} ${MONTHS[p.m]}`;
}

/** "03 Dec, 14:32" (or with seconds) in site time. */
export function fmtSiteDateTime(ms: number, withSeconds = false): string {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MONTHS[p.m]}, ${fmtSiteTime(ms, withSeconds)}`;
}

export function fmtClock(d: Date): { time: string; date: string } {
  return {
    time: d.toLocaleTimeString('en-GB', { timeZone: SITE_TZ, hour12: false }),
    date: d.toLocaleDateString('en-GB', {
      timeZone: SITE_TZ,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }),
  };
}

/** Offline label for a meter card: a meter that never produced a reading was never connected. */
export function fmtOfflineLabel(lastSeen: string | null | undefined, now = new Date()): string {
  return lastSeen ? `Comm fail since ${fmtSince(lastSeen, now)}` : 'Never connected';
}

// Made once: fmtSince runs for every meter on every redraw.
const sinceDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ });
const sinceTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: SITE_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const sinceDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: SITE_TZ,
  day: '2-digit',
  month: 'short',
});

/** "14:32" in site time, for "since" labels. Today's date is omitted. */
export function fmtSince(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  // An invalid `now` is never the same day (format() would throw on it).
  const sameDay = !Number.isNaN(now.getTime()) && sinceDayKey.format(d) === sinceDayKey.format(now);
  const t = sinceTime.format(d);
  if (sameDay) return t;
  return `${sinceDay.format(d)} ${t}`;
}

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
