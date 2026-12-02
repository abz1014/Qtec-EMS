import { useEffect, useState } from 'react';
import { SITE_TZ, fmtClock } from '../lib/time';

/** Site clock. Always Asia/Karachi, whatever the browser's time zone. */
export function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const { time, date } = fmtClock(now);
  return (
    <div className="text-right leading-tight" title={`${SITE_TZ} (PKT, UTC+5) · ${date}`}>
      <time dateTime={now.toISOString()} className="num block text-sm font-semibold">
        {time} <span className="text-[11px] font-medium text-muted">PKT</span>
      </time>
    </div>
  );
}
