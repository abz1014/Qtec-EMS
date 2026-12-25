/**
 * The note of a report on the held energy readings it leaves out (C-1). It is worded in the past tense because a
 * report is kept: the line stays true when a saved report or a file is opened later.
 */

/** The held jumps of one meter in the report's period. */
export interface HeldMeter {
  name: string;
  readings: number;
}

export interface HeldInReport {
  open: readonly HeldMeter[];
  /** Decisions the totals do not include yet. */
  waiting: number;
}

/** What a report says when the held readings could not be read. */
export const HELD_NOTE_FAILED =
  'Could not check for held energy readings, so this total may leave energy out.';

const count = (n: number): string => n.toLocaleString('en-US');

/** A note has at most 500 characters and a meter name up to 140: a long name is cut. */
const NAME_MAX = 60;
const shortName = (s: string): string => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1)}…` : s);

/** At most three meter names. */
function namesText(meters: readonly HeldMeter[]): string {
  const names = [...new Set(meters.map((m) => m.name))];
  const shown = names.slice(0, 3).map(shortName).join(', ');
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

/** The note lines of a report; none when nothing is held and no decision waits. */
export function heldReportNotes({ open, waiting }: HeldInReport): string[] {
  const held = open.reduce((a, m) => a + m.readings, 0);
  const out: string[] = [];
  if (held > 0)
    out.push(
      held === 1
        ? `1 reading was held for review when this report was made (${namesText(open)}). It is not counted.`
        : `${count(held)} readings were held for review when this report was made (${namesText(open)}). They are not counted.`,
    );
  if (waiting > 0)
    out.push(
      waiting === 1
        ? '1 decision on a held reading was not in the totals yet when this report was made.'
        : `${count(waiting)} decisions on held readings were not in the totals yet when this report was made.`,
    );
  return out;
}
