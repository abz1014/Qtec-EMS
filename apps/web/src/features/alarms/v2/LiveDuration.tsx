import { useEffect, useState } from 'react';
import type { AlarmV2Dto } from './contract';
import { fmtDuration } from './model';

/**
 * Duration of an alarm. An active alarm reads "ongoing N s", so it re-renders itself every second while
 * it is under a minute old and every 15 s after that (X3Q-P1-07); a cleared alarm is static.
 * `now` is the page clock and the value shown until the first tick.
 */
export function LiveDuration({
  alarm,
  now,
}: {
  alarm: Pick<AlarmV2Dto, 'state' | 'startedAt' | 'clearedAt' | 'durationS'>;
  now: number;
}) {
  const active = alarm.state === 'active';
  const [own, setOwn] = useState<number | null>(null);
  const t = own !== null && own > now ? own : now;
  const young = t - Date.parse(alarm.startedAt) < 60_000;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setOwn(Date.now()), young ? 1000 : 15_000);
    return () => clearInterval(id);
  }, [active, young]);
  return <>{fmtDuration(alarm, active ? t : now)}</>;
}
