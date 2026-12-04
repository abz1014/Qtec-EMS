import type { AlarmCountsDto } from '@qtech-ems/contracts';

export interface CountableAlarm {
  priority: string;
  state: string;
  acknowledgedAt?: string | null;
  /** ISO time until which the alarm is shelved. */
  shelvedUntil?: string | null;
  suppressed?: boolean;
}

/** AD-B3: does this alarm count (active, or returned to normal and unacknowledged; not suppressed or shelved)? */
export function isCountedAd3(a: CountableAlarm, now = Date.now()): boolean {
  const active = a.state === 'active';
  const rtnUnacked = a.state === 'cleared' && !a.acknowledgedAt;
  if (!active && !rtnUnacked) return false;
  if (a.suppressed) return false;
  return !(a.shelvedUntil && Date.parse(a.shelvedUntil) > now);
}

/**
 * AD-B3 counting: active (acked or not) and returned-to-normal-unacknowledged alarms count; shelved and
 * suppressed ones do not (shelved are only tallied); `info` is its own bucket, not in H/M/L.
 */
export function countAlarmsAd3(items: readonly CountableAlarm[], now = Date.now()): AlarmCountsDto {
  const c: AlarmCountsDto = { high: 0, medium: 0, low: 0, info: 0, unacked: 0, shelved: 0 };
  for (const a of items) {
    const active = a.state === 'active';
    const acked = !!a.acknowledgedAt;
    const rtnUnacked = a.state === 'cleared' && !acked;
    if (!active && !rtnUnacked) continue;
    if (a.suppressed) continue;
    if (a.shelvedUntil && Date.parse(a.shelvedUntil) > now) {
      c.shelved += 1;
      continue;
    }
    if (a.priority === 'high' || a.priority === 'medium' || a.priority === 'low')
      c[a.priority] += 1;
    else if (a.priority === 'info') c.info += 1;
    if (!acked) c.unacked += 1;
  }
  return c;
}
