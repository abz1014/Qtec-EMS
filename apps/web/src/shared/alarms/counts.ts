import type { AlarmCountsDto } from '@qtech-ems/contracts';

export interface CountableAlarm {
  /** Absent is treated as a counted, non-info alarm by `isCountedAd3`; `countAlarmsAd3` tallies no bucket for it. */
  priority?: string;
  state: string;
  acknowledgedAt?: string | null;
  /** ISO time until which the alarm is shelved. */
  shelvedUntil?: string | null;
  suppressed?: boolean;
  /** `notCounted`: an informational record (the data gap after a line outage) that is in no count. */
  detail?: Record<string, unknown> | null;
}

type Ad3State = 'counted' | 'shelved' | 'no';

/** The one AD-B3 rule: active or returned-to-normal-unacknowledged; suppressed never; shelved is only tallied. */
function ad3State(a: CountableAlarm, now: number): Ad3State {
  const active = a.state === 'active';
  const rtnUnacked = a.state === 'cleared' && !a.acknowledgedAt;
  if (!active && !rtnUnacked) return 'no';
  if (a.suppressed || a.detail?.['notCounted'] === true) return 'no';
  return a.shelvedUntil && Date.parse(a.shelvedUntil) > now ? 'shelved' : 'counted';
}

/** AD-B3: does this alarm count towards a High/Medium/Low figure? `info` is its own bucket, so it does not. */
export function isCountedAd3(a: CountableAlarm, now = Date.now()): boolean {
  return a.priority !== 'info' && ad3State(a, now) === 'counted';
}

/**
 * AD-B3 counting: active (acked or not) and returned-to-normal-unacknowledged alarms count; shelved and
 * suppressed ones do not (shelved are only tallied); `info` is its own bucket, not in H/M/L.
 */
export function countAlarmsAd3(items: readonly CountableAlarm[], now = Date.now()): AlarmCountsDto {
  const c: AlarmCountsDto = { high: 0, medium: 0, low: 0, info: 0, unacked: 0, shelved: 0 };
  for (const a of items) {
    const st = ad3State(a, now);
    if (st === 'no') continue;
    if (st === 'shelved') {
      c.shelved += 1;
      continue;
    }
    if (a.priority === 'high' || a.priority === 'medium' || a.priority === 'low')
      c[a.priority] += 1;
    else if (a.priority === 'info') c.info += 1;
    if (!a.acknowledgedAt) c.unacked += 1;
  }
  return c;
}
