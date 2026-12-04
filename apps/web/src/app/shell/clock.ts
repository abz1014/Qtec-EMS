import { siteParts } from '@qtech-ems/contracts';
import { fmtSiteTime } from '@/shared/lib/time';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Top-bar clock text in site time (Asia/Karachi): "Thu 03 Dec 2026  21:15:22 PKT". */
export function barClock(ms: number): string {
  const p = siteParts(ms);
  const d = String(p.d).padStart(2, '0');
  return `${DOW[p.wd]} ${d} ${MON[p.m]} ${p.y}  ${fmtSiteTime(ms, true)} PKT`;
}
