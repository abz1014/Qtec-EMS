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

/*
 * The amounts of a held jump. The only place that reads the API's amount fields: MK-3 is renaming them to carry a
 * unit, because reactive (kvarh) and apparent (kVAh) energy will be held too.
 */
export type EnergyUnit = 'kWh' | 'kvarh' | 'kVAh';

export function energyUnitOf(h: HeldEnergy): EnergyUnit {
  const unit = h.unit?.toLowerCase() ?? '';
  return unit.includes('varh') ? 'kvarh' : unit.includes('vah') ? 'kVAh' : 'kWh';
}

const POWER_UNIT = { kWh: 'kW', kvarh: 'kvar', kVAh: 'kVA' } as const;

export const energyText = (v: number, unit: EnergyUnit): string =>
  `${numText(Math.round(v * 100) / 100)} ${unit}`;

export const jumpText = (h: HeldEnergy): string => energyText(h.jumpKwh, energyUnitOf(h));
export const allowedText = (h: HeldEnergy): string => energyText(h.allowedKwh, energyUnitOf(h));
export const maxPowerText = (h: HeldEnergy): string =>
  `${numText(h.limitKw)} ${POWER_UNIT[energyUnitOf(h)]}`;

/** The sum of several jumps, one figure per unit: kWh and kvarh are never added together. */
export function jumpTotalText(items: readonly HeldEnergy[]): string {
  const sums = new Map<EnergyUnit, number>();
  for (const h of items) sums.set(energyUnitOf(h), (sums.get(energyUnitOf(h)) ?? 0) + h.jumpKwh);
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

/** The one sentence that says why the reading was held. */
export function jumpSentence(h: HeldEnergy): string {
  const span = durationText(spanMs(h));
  const floor = spanMs(h) < 60_000 ? ' (counted as 1 minute)' : '';
  return `The counter rose by ${jumpText(h)} in ${span}${floor}. This meter can use at most ${allowedText(h)} in that time.`;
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
  `Max ${maxPowerText(h)} x tolerance ${numText(h.tolerance)}: ${limitSourceText(h)}.`;

/**
 * The recount has not happened although it was due. The API will name this `late`; until then a pending decision
 * past its expected time counts.
 */
export function recountLate(h: HeldEnergy, now = Date.now()): boolean {
  const t = h.review?.totals;
  if (!t) return false;
  const status: string = t.status;
  return (
    status === 'late' || (status === 'pending' && !!t.expectedBy && Date.parse(t.expectedBy) < now)
  );
}

/** Whether the totals show a decision. "Already include" only when the API says `updated`. */
export function totalsText(h: HeldEnergy): string {
  const t = h.review?.totals;
  if (!t) return 'It is not counted in any total until someone decides.';
  if (t.status === 'unchanged') return 'No total changes: this energy stays out of the totals.';
  if (t.status === 'updated') return 'The totals already include this decision.';
  if (recountLate(h))
    return 'The recount is taking longer than expected. The totals are not right yet.';
  return t.expectedBy
    ? `Totals are normally right by about ${clockText(t.expectedBy)} (site time).`
    : 'Totals are normally right within about 15 minutes.';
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
    const total = jumpTotalText(open);
    parts.push(
      open.length === 1
        ? `1 reading needs review (${names}, ${total}). It is not counted.`
        : `${open.length} readings need review (${names}, ${total}). They are not counted.`,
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
    const when = pending.some((h) => recountLate(h))
      ? '; the recount is taking longer than expected'
      : by
        ? `; totals are normally right by about ${clockText(by)}`
        : '';
    parts.push(`${what} not in the totals yet${when}.`);
  }
  return parts.length ? `Energy held for review: ${parts.join(' ')}` : null;
}
