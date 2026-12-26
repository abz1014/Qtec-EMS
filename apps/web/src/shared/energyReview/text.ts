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

/** A number with the decimals it has, at most three. */
export const numText = (v: number): string =>
  v.toLocaleString('en-US', { maximumFractionDigits: 3 });

/** A counter value or a change of it, with the counter's own unit. */
export const counterText = (v: number, unit: string | null): string =>
  unit ? `${numText(v)} ${unit}` : `${numText(v)} (unit not set)`;

export type EnergyUnit = HeldEnergy['jumpUnit'];

/** An amount of energy, in the unit the API gives with it. Never the counter's unit. */
export const energyText = (v: number, unit: EnergyUnit): string =>
  `${numText(Math.round(v * 100) / 100)} ${unit}`;

export const jumpText = (h: HeldEnergy): string => energyText(h.jump, h.jumpUnit);
export const allowedText = (h: HeldEnergy): string => energyText(h.allowed, h.jumpUnit);
/** "Max kW 554". */
export const limitText = (h: HeldEnergy): string => `Max ${h.limitUnit} ${numText(h.limit)}`;

/** The sum of several jumps, one figure per unit: kWh and kvarh are never added together. */
export function jumpTotalText(items: readonly HeldEnergy[]): string {
  const sums = new Map<EnergyUnit, number>();
  for (const h of items) sums.set(h.jumpUnit, (sums.get(h.jumpUnit) ?? 0) + h.jump);
  return [...sums].map(([unit, v]) => energyText(v, unit)).join(' and ');
}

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

/** What happened, in one sentence. */
export function jumpSentence(h: HeldEnergy): string {
  const floor = spanMs(h) < 60_000 ? ' (counted as 1 minute)' : '';
  return `The counter jumped by ${jumpText(h)} in ${durationText(spanMs(h))}${floor}. At most ${allowedText(h)} is possible with ${limitText(h)}.`;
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
      return 'where the limit came from is not recorded';
  }
}

export const toleranceText = (h: HeldEnergy): string =>
  `${limitText(h)}: ${limitSourceText(h)}. The check allows ${numText(h.tolerance)} times this.`;

export const UPDATE_TIME = 'Totals are normally updated within about 15 minutes.';

/** A replaced meter (F-11): none of the jump is in the meter's time at its place, as the server marks it. */
export const outsidePlace = (h: HeldEnergy): boolean => h.place?.deviceId === null;

export const OUTSIDE_TEXT =
  'This reading is from a time when the meter was not at its place. It is in no total of the place. Accepting it changes no total of the place.';
/** A rejected reading is worked out again between its good neighbours, which can lie in the meter's time. */
export const OUTSIDE_REJECT_TEXT =
  'Rejecting it can change the total of the place if it is close to the change of meter.';
export const OUTSIDE_LINE = 'Not at its place then: not in its totals';

/** The jump counts for its place, but some of its minutes are before the meter took over or after it left. */
export function acrossChange(h: HeldEnergy): boolean {
  if (!h.place?.deviceId) return false;
  const { since, until } = h.place;
  const lastMinute = Math.floor(Date.parse(h.current.time) / 60_000) * 60_000;
  return (
    (!!since && Date.parse(h.previous.time) < Date.parse(since)) ||
    (!!until && lastMinute > Date.parse(until))
  );
}
export const PART_TEXT = 'The part from its time at the place is added.';

/** Whether the totals show a decision. "Include" only when the API says `updated`. */
export function totalsText(h: HeldEnergy): string {
  // a rejection can move a total of the place, so it is told like any other decision
  if (outsidePlace(h) && h.review?.decision !== 'reject') return OUTSIDE_TEXT;
  if (h.review?.decision === 'reject' && h.review.heldAgainOpen)
    return 'The wrong reading is out. The energy between the good readings is held again.';
  switch (h.review?.totals.status) {
    case undefined:
      return 'It is not counted in any total until someone decides.';
    case 'pending':
      return UPDATE_TIME;
    case 'late':
      return 'The recount is taking longer than expected. The totals are not right yet.';
    case 'updated':
      return 'The totals include this decision.';
    case 'held_again':
      return 'Accepted, but held again: this energy is out of the totals.';
    case 'unchanged':
      return 'No total changes: this energy stays out of the totals.';
  }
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

export const TOO_MANY =
  'More than 1,000 held readings are waiting. This total may be too low. Check Max kW of the meters.';

const FILE_TOO_MANY =
  'More than 1,000 held readings were waiting when this file was made. This total may be too low.';

/** At most three meter names. */
function namesText(items: readonly HeldEnergy[]): string {
  const meters = [...new Set(items.map((h) => h.deviceName))];
  return meters.length > 3
    ? `${meters.slice(0, 3).join(', ')} and ${meters.length - 3} more`
    : meters.join(', ');
}

/** The note on a small card: a count and nothing else. */
export function cardNoteText(open: number, waiting: number, tooMany?: boolean): string | null {
  if (tooMany) return TOO_MANY;
  if (open > 0)
    return `${fmtNumber(open, 0)} held ${open === 1 ? 'reading is' : 'readings are'} not counted.`;
  if (waiting > 0)
    return `${fmtNumber(waiting, 0)} ${waiting === 1 ? 'decision is' : 'decisions are'} not in the totals yet.`;
  return null;
}

interface NoteOptions {
  /** Add up the jumps: not for a whole site, where a main meter and the meters below it would be added. */
  amounts: boolean;
  /** There are more held readings than were read. */
  tooMany?: boolean | undefined;
  /** Held meters under the main meter: the site total may be right without them. */
  below?: ((h: HeldEnergy) => boolean) | undefined;
}

/** The sentences of the note, in the present for a screen or in the past for a file that is kept. */
function noteText(
  open: readonly HeldEnergy[],
  waiting: readonly HeldEnergy[],
  opts: NoteOptions,
  file: boolean,
): string | null {
  const parts: string[] = [];
  if (opts.tooMany) return file ? FILE_TOO_MANY : TOO_MANY;
  const under = open.filter((h) => opts.below?.(h));
  const counted = open.filter((h) => !opts.below?.(h));
  const needs = file ? 'needed' : 'needs';
  const need = file ? 'needed' : 'need';
  const notCounted = (n: number) =>
    file
      ? n === 1
        ? 'It was not counted.'
        : 'They were not counted.'
      : n === 1
        ? 'It is not counted.'
        : 'They are not counted.';
  const missing = file ? 'may have been missing' : 'may be missing';
  if (counted.length > 0) {
    const what = opts.amounts
      ? `${namesText(counted)}, ${jumpTotalText(counted)}`
      : namesText(counted);
    parts.push(
      counted.length === 1
        ? `1 reading ${needs} review (${what}). ${notCounted(1)}`
        : `${fmtNumber(counted.length, 0)} readings ${need} review (${what}). ${notCounted(counted.length)}`,
    );
  }
  if (under.length > 0) {
    parts.push(
      under.length === 1
        ? `1 reading ${needs} review on a meter below the main meter (${namesText(under)}). It ${missing} in area figures.`
        : `${fmtNumber(under.length, 0)} readings ${need} review on meters below the main meter (${namesText(under)}). They ${missing} in area figures.`,
    );
  }
  if (waiting.length > 0) {
    const one = waiting.length === 1;
    const what = one ? '1 decision' : `${fmtNumber(waiting.length, 0)} decisions`;
    const were = file ? (one ? 'was' : 'were') : one ? 'is' : 'are';
    const when = waiting.some((h) => h.review?.totals.status === 'late')
      ? 'The recount is taking longer than expected.'
      : UPDATE_TIME;
    parts.push(`${what} ${were} not in the totals yet.${file ? '' : ` ${when}`}`);
  }
  if (!parts.length) return null;
  const head = file ? 'Energy held for review when this file was made' : 'Energy held for review';
  return `${head}: ${parts.join(' ')}`;
}

/**
 * The note on a total: the held jumps it leaves out. A held jump must never look like zero use. `waiting` are the
 * decided jumps the totals do not show yet. Null when there is nothing to say.
 */
export const heldNoteText = (
  open: readonly HeldEnergy[],
  waiting: readonly HeldEnergy[],
  opts: NoteOptions = { amounts: true },
): string | null => noteText(open, waiting, opts, false);

/** The same note as the last line of a CSV file, true also when the file is opened later. */
export const heldFileText = (
  open: readonly HeldEnergy[],
  waiting: readonly HeldEnergy[],
  opts: NoteOptions,
): string | null => noteText(open, waiting, opts, true);
