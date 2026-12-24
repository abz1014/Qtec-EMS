import type { HeldEnergy } from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';

/** The words of the held-energy screen and of the note on totals, kept in one place. */

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** `24 Dec 2026, 14:32:05` in site time. */
export const whenText = (iso: string): string => WHEN.format(new Date(iso)).replace(/ at /, ', ');

/** `14:45` in site time. */
export const clockText = (iso: string): string => whenText(iso).slice(-8, -3);

/** A number with the decimals it has, at most three. */
export const numText = (v: number): string =>
  v.toLocaleString('en-US', { maximumFractionDigits: 3 });

export const kwhText = (v: number): string => `${numText(Math.round(v * 100) / 100)} kWh`;

const plural = (n: number, word: string) => `${fmtNumber(n, 0)} ${word}${n === 1 ? '' : 's'}`;

/** "20 seconds", "1 minute", "2 hours 5 minutes", "3 days 4 hours". */
export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return plural(s, 'second');
  const min = Math.floor(s / 60);
  if (min < 60) return plural(min, 'minute');
  const h = Math.floor(min / 60);
  if (h < 24)
    return min % 60 ? `${plural(h, 'hour')} ${plural(min % 60, 'minute')}` : plural(h, 'hour');
  const d = Math.floor(h / 24);
  return h % 24 ? `${plural(d, 'day')} ${plural(h % 24, 'hour')}` : plural(d, 'day');
}

/** Time between the two readings of a jump. */
export const spanMs = (h: HeldEnergy): number =>
  Date.parse(h.current.time) - Date.parse(h.previous.time);

/** Since when it waits for a decision. */
export const waitingSince = (h: HeldEnergy): string => h.heldAt ?? h.current.time;

/** The one sentence that says why the reading was held. */
export function jumpSentence(h: HeldEnergy): string {
  const span = durationText(spanMs(h));
  const floor = spanMs(h) < 60_000 ? ' (counted as 1 minute)' : '';
  return `The counter rose by ${kwhText(h.jumpKwh)} in ${span}${floor}. This meter can use at most ${kwhText(h.allowedKwh)} in that time.`;
}

/** Where the Max kW behind the limit comes from. */
export function limitSourceText(h: HeldEnergy): string {
  switch (h.limitSource) {
    case 'entered':
      return 'entered for this meter';
    case 'derived':
      return 'worked out from the meter’s CT primary and line voltage';
    case 'default':
      return 'the default, because Max kW is not set for this meter';
    default:
      return 'the limit in force at that time';
  }
}

export const limitText = (h: HeldEnergy): string =>
  `Max ${numText(h.limitKw)} kW x tolerance ${numText(h.tolerance)}: ${limitSourceText(h)}.`;

/** When the totals show a decision. */
export function totalsText(h: HeldEnergy): string {
  const t = h.review?.totals;
  if (!t) return 'It is not counted in any total until someone decides.';
  if (t.status === 'unchanged') return 'No total changes: this energy stays out of the totals.';
  if (t.status === 'updated') return 'The totals already include this decision.';
  return t.expectedBy
    ? `The totals will be right by ${clockText(t.expectedBy)} (site time).`
    : 'The totals will be right after the next recount.';
}

export function decisionText(h: HeldEnergy): string {
  const r = h.review;
  if (!r) return 'Waiting for a decision';
  if (r.decision === 'accept') return 'Accepted';
  if (r.decision === 'meter_replaced') return 'Meter replaced';
  return r.wrongReading === 'previous'
    ? 'Rejected (the reading before the jump was wrong)'
    : 'Rejected (the reading after the jump was wrong)';
}

/**
 * The note on a total: the held jumps it leaves out. A held jump must never look like zero use. Null when there is
 * nothing to say.
 */
export function heldNoteText(
  open: readonly HeldEnergy[],
  pending: readonly HeldEnergy[],
): string | null {
  const parts: string[] = [];
  if (open.length > 0) {
    const meters = [...new Set(open.map((h) => h.deviceName))];
    const names =
      meters.length > 3
        ? `${meters.slice(0, 3).join(', ')} and ${meters.length - 3} more`
        : meters.join(', ');
    const kwh = kwhText(open.reduce((a, h) => a + h.jumpKwh, 0));
    parts.push(
      open.length === 1
        ? `1 reading needs review (${names}, ${kwh}). It is not counted.`
        : `${open.length} readings need review (${names}, ${kwh}). They are not counted.`,
    );
  }
  if (pending.length > 0) {
    const by = pending
      .map((h) => h.review?.totals.expectedBy)
      .filter((x): x is string => !!x)
      .sort()
      .at(-1);
    const what =
      pending.length === 1 ? '1 reviewed reading is' : `${pending.length} reviewed readings are`;
    const when = by ? `; the totals will be right by ${clockText(by)}` : '';
    parts.push(`${what} not in the totals yet${when}.`);
  }
  return parts.length ? `Energy held for review: ${parts.join(' ')}` : null;
}
