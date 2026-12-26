import { siteParts, type PlaceLink } from '@qtech-ems/contracts';

/**
 * Data health of places with replaced meters (plan item F-11, R5-5). A place is named by its newest meter; its line
 * takes each meter for its own time at the place, and the time between two meters counts as missing.
 */

/** The links behind each newest meter, oldest change first. */
export function placesOf(links: readonly PlaceLink[]): Map<string, PlaceLink[]> {
  const byNew = new Map(links.map((l) => [l.newDeviceId, l]));
  const ended = new Set(links.map((l) => l.oldDeviceId));
  const out = new Map<string, PlaceLink[]>();
  for (const newest of byNew.keys()) {
    if (ended.has(newest)) continue;
    const chain: PlaceLink[] = [];
    for (let l = byNew.get(newest); l && !chain.includes(l); l = byNew.get(l.oldDeviceId))
      chain.unshift(l);
    out.set(newest, chain);
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** "10 Mar 05:30" in site time. */
function when(at: string | Date): string {
  const ms = new Date(at).getTime();
  const p = siteParts(ms);
  return `${two(p.d)} ${MONTHS[p.m]} ${two(p.h)}:${two(new Date(ms).getUTCMinutes())}`;
}

/** "1 minute", "45 minutes", "1 h 30 min", "9 days 23 h 30 min". */
function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const days = Math.floor(minutes / 1440);
  const h = Math.floor(minutes / 60) % 24;
  const min = minutes % 60;
  return [
    days ? `${days} ${days === 1 ? 'day' : 'days'}` : '',
    h ? `${h} h` : '',
    min ? `${min} min` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The note of a place's line: each change with both meters, and how long there was no meter in the range. */
export function replacementNote(
  changes: readonly PlaceLink[],
  name: (deviceId: string) => string,
  gapMinutes: number,
): string {
  const parts = changes.map(
    (l) => `on ${when(l.oldEndAt)}: ${name(l.oldDeviceId)} by ${name(l.newDeviceId)}`,
  );
  const gap = gapMinutes > 0 ? `; no data for ${duration(gapMinutes)}` : '';
  return `Meter replaced ${parts.join('; ')}${gap}.`;
}
