import { useEffect, useState } from 'react';
import { SITE_TZ, fmtClock } from '../lib/time';

export function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const { time, date } = fmtClock(now);
  return (
    <div className="text-right leading-tight" title={SITE_TZ}>
      <time dateTime={now.toISOString()} className="num block text-xl font-semibold">
        {time}
      </time>
      <span className="text-xs text-dim">{date} · PKT</span>
    </div>
  );
}
