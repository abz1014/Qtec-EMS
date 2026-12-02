export const SITE_TZ = 'Asia/Karachi';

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

/** "14:32" in site time, for "since" labels. Today's date is omitted. */
export function fmtSince(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const sameDay =
    d.toLocaleDateString('en-CA', { timeZone: SITE_TZ }) ===
    now.toLocaleDateString('en-CA', { timeZone: SITE_TZ });
  const t = d.toLocaleTimeString('en-GB', {
    timeZone: SITE_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (sameDay) return t;
  const day = d.toLocaleDateString('en-GB', { timeZone: SITE_TZ, day: '2-digit', month: 'short' });
  return `${day} ${t}`;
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
