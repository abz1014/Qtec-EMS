import { fmtNumber } from '@/shared/lib/format';
import { fmtSince } from '@/shared/lib/time';
import { CELLS } from './digits';

export type PlateState = 'live' | 'late' | 'alarm' | 'lost' | 'never' | 'off' | 'retired';
export type PlatePriority = 'high' | 'medium' | 'low';
export type PlateRow = 'p' | 'i' | null;
export type PlateSize = 'full' | 'diagram' | 'compact';
export type RowUnit = 'kW' | 'A' | 'kWh';

export const DASHES = '----';

/** States in which the meter has no values to show. */
export function isDead(state: PlateState): boolean {
  return state === 'lost' || state === 'never' || state === 'off' || state === 'retired';
}

/** The alarm that leads the plate (highest priority, then newest). */
export interface PlateAlarm {
  /** the alarm's normal text */
  message: string;
  /** high-current alarms only: the current and the alarm rule's limit */
  highCurrent?: { value: number | null; limit: number | null };
  acknowledged?: boolean;
  /** ended, not acknowledged */
  ended?: boolean;
  /** how many more counted alarms the meter has */
  others?: number;
}

export interface StatusInput {
  state: PlateState;
  /** ISO time of the last answer, state 'lost' */
  since?: string | null;
  now?: Date;
  /** the live stream is down and the last poll failed (state 'lost') */
  screenStale?: boolean;
  alarm?: PlateAlarm;
}

/** The alarm's status and its shorter forms; ", seen" and "+2" stay in all of them. */
function alarmForms(a: PlateAlarm): string[] {
  const more = a.others && a.others > 0 ? ` +${a.others}` : '';
  if (a.ended) {
    return ['Ended, not acknowledged', 'Ended, not seen', 'Ended'].map((t) => `${t}${more}`);
  }
  const suffix = `${a.acknowledged ? ', seen' : ''}${more}`;
  const value = a.highCurrent?.value;
  const limit = a.highCurrent?.limit;
  if (
    typeof value === 'number' &&
    typeof limit === 'number' &&
    Number.isFinite(value) &&
    Number.isFinite(limit) &&
    limit > 0
  ) {
    const percent = `${Math.round((value / limit) * 100)}%${suffix}`;
    return [`Overcurrent ${percent}`, percent];
  }
  return [`${a.message}${suffix}`];
}

function lostForms(since: string | null | undefined, now: Date | undefined): string[] {
  if (!since) return ['Comm lost'];
  const when = fmtSince(since, now);
  // today "13:47", an older day "28 Dec 13:47"
  const cut = when.lastIndexOf(' ');
  if (cut < 0) return [`Comm lost since ${when}`, `Comm lost ${when}`, 'Comm lost'];
  const day = when.slice(0, cut);
  return [`Comm lost since ${when}`, `Comm lost since ${day}`, `Comm lost ${day}`, 'Comm lost'];
}

/** The status of the plate: the exact text first, then shorter forms for a plate without the room. */
export function statusForms({
  state,
  since,
  now,
  screenStale,
  alarm,
}: StatusInput): [string, ...string[]] {
  if (state === 'off' || state === 'retired') return ['Retired'];
  if (screenStale) return ['Screen not updating', 'Not updating'];
  if (state === 'never') return ['Never connected', 'Not connected'];
  if (state === 'lost') return lostForms(since, now) as [string, ...string[]];
  if (alarm) return alarmForms(alarm) as [string, ...string[]];
  return state === 'late' ? ['Late reading', 'Late'] : ['Live'];
}

/** The exact status text of the plate. */
export function statusText(input: StatusInput): string {
  return statusForms(input)[0];
}

/** Everything the plate takes from the status, as simple values (the plate is memoised). */
export function statusProps(input: StatusInput): {
  status: string;
  statusShort: string;
  alarmText: string | undefined;
  alarmEnded: boolean;
} {
  const [status, ...shorter] = statusForms(input);
  const { alarm } = input;
  // a meter without data says "Comm lost": the alarm is then told beside the status
  const untold = alarm && (isDead(input.state) || input.screenStale);
  return {
    status,
    statusShort: shorter.join('\n'),
    alarmText: untold ? alarmForms(alarm)[0] : undefined,
    alarmEnded: alarm?.ended === true,
  };
}

/** Which row an alarm on this tag colours; other tags colour no row. */
export function alarmRowOf(tagKey: string | null | undefined): PlateRow {
  if (tagKey?.startsWith('i_')) return 'i';
  if (tagKey?.startsWith('p_')) return 'p';
  return null;
}

const MEGA: Record<RowUnit, string> = { kW: 'MW', A: 'kA', kWh: 'MWh' };

/** Cells a text takes: the dot shares one, the minus sign has its own. */
const cellsOf = (text: string) => text.replace('.', '').length;

/**
 * One value row: digits (no thousands comma) and unit. One decimal (owner, 2026-12-29). A value too long for the nine
 * cells first loses the decimal, then is shown in MW, kA or MWh. A digit is never cut; a missing value is `----`.
 */
export function formatRow(value: number | null, unit: RowUnit): { text: string; unit: string } {
  if (value === null || !Number.isFinite(value)) return { text: DASHES, unit };
  const plain = (v: number, decimals: number) => fmtNumber(v, decimals).replaceAll(',', '');
  for (const [v, u] of [
    [value, unit],
    [value / 1000, MEGA[unit]],
  ] as const) {
    for (const decimals of [1, 0]) {
      const text = plain(v, decimals);
      if (cellsOf(text) <= CELLS) return { text, unit: u };
    }
  }
  return { text: DASHES, unit };
}

/** A value as words, with the thousands comma, for the hover text and screen readers. */
function spoken(value: number | null, unit: RowUnit): string {
  return value === null || !Number.isFinite(value) ? 'no value' : `${fmtNumber(value, 1)} ${unit}`;
}

export interface PlateValues {
  name: string;
  state: PlateState;
  status: string;
  kw: number | null;
  amps: number | null;
  kwh: number | null;
  energyLabel: string;
  priority?: PlatePriority;
  /** the alarm's text when the status does not carry it */
  alarmText?: string;
  notes?: string;
}

export function displayName(name: string): string {
  return name.trim() || 'Unnamed meter';
}

const PRIORITY: Record<PlatePriority, string> = { high: 'High', medium: 'Medium', low: 'Low' };

function alarmLine({ priority, alarmText }: PlateValues): string | null {
  if (!priority) return null;
  return `${PRIORITY[priority]} alarm${alarmText ? `: ${alarmText}` : ''}`;
}

/** The values as lines of the hover text; a meter without data has no values to tell. */
function valueLines({ state, kw, amps, kwh, energyLabel }: PlateValues): string[] {
  if (isDead(state)) return [];
  return [
    `Power ${spoken(kw, 'kW')}`,
    `Current ${spoken(amps, 'A')}`,
    `Energy ${energyLabel.toLowerCase()} ${spoken(kwh, 'kWh')}`,
  ];
}

/** The whole hover text: nothing that is shortened on the plate is shortened here. */
export function hoverText(plate: PlateValues): string {
  return [
    displayName(plate.name),
    plate.status,
    alarmLine(plate),
    ...valueLines(plate),
    plate.notes,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The one label of the clickable plate; everything drawn inside it is hidden from screen readers. */
export function ariaLabel(plate: PlateValues, action?: string): string {
  const { name, state, status, kw, amps, kwh, energyLabel, notes } = plate;
  const alarm = alarmLine(plate);
  const values = isDead(state)
    ? null
    : `Power ${spoken(kw, 'kW')}, current ${spoken(amps, 'A')}, energy ${energyLabel.toLowerCase()} ${spoken(kwh, 'kWh')}`;
  const sentences = [
    `${displayName(name)}: ${status}`,
    alarm,
    values,
    ...(notes?.split('\n') ?? []),
  ]
    .filter(Boolean)
    .map((s) => `${s}.`);
  return [...sentences, action].filter(Boolean).join(' ');
}

/** Size of the plate from its width on screen (never drawn narrower than 149 px by the diagram). */
export function sizeForWidth(px: number): PlateSize {
  if (px >= 320) return 'full';
  return px >= 200 ? 'diagram' : 'compact';
}

/** Advance widths of Saira in thousandths of an em (measured in Chromium, weights 500 and 600, rounded up). */
const ADVANCES: [number, string][] = [
  [260, " '"],
  [280, 'ijl.,:;'],
  [300, '|'],
  [320, 'I!'],
  [340, '()'],
  [380, '[]-_'],
  [400, '1rtJ/\\'],
  [420, 'f'],
  [480, 'c'],
  [500, 's'],
  [540, 'zL+'],
  [560, 'ekvx'],
  [580, '7aoCF'],
  [600, 'bdghnpquyT'],
  [620, '23EZ'],
  [640, '5SY'],
  [660, '4P'],
  [680, '069BGKRVX'],
  [700, '8AD'],
  [720, 'OQU'],
  [740, 'HN&'],
  [840, 'w…'],
  [860, '%'],
  [880, 'm'],
  [920, 'M'],
  [1000, 'W'],
];
const ADVANCE = new Map(ADVANCES.flatMap(([w, chars]) => [...chars].map((c) => [c, w] as const)));

const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const segmenter = new Intl.Segmenter();
/** A text as the characters a reader sees: an emoji of several code points is one. */
const graphemes = (text: string) => Array.from(segmenter.segment(text), (s) => s.segment);

/** Width by estimate. A character that was not measured counts as wide, so that the text is never too long. */
export function textWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const g of graphemes(text)) {
    em += PICTURE.test(g) ? 1400 : (ADVANCE.get(g.normalize('NFD')[0]!) ?? 1000);
  }
  return (em / 1000) * fontSize;
}

/**
 * Cuts a text so that it fits and ends it with "…". A word with a digit in it (a time, a date, a number, a
 * percentage) is kept whole or left out.
 */
export function fitText(text: string, fontSize: number, maxWidth: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const chars = graphemes(text);
  for (let n = chars.length - 1; n > 0; n--) {
    const head = chars.slice(0, n).join('');
    const rest = chars.slice(n).join('');
    const word = (/\S*$/.exec(head)?.[0] ?? '') + (/^\S*/.exec(rest)?.[0] ?? '');
    if (/\S$/.test(head) && /^\S/.test(rest) && /\d/.test(word)) continue;
    const cut = `${head.replace(/[\s,;:]+$/, '')}…`;
    if (textWidth(cut, fontSize) <= maxWidth) return cut;
  }
  return '…';
}

/** A status without listed short forms: the alarm's own text is cut, ", seen" and "+2" stay. */
function cutStatus(status: string, fontSize: number, maxWidth: number): string {
  const suffix = /(, seen)?( \+\d+)?$/.exec(status)![0];
  const head = status.slice(0, status.length - suffix.length);
  if (textWidth(status, fontSize) <= maxWidth) return status;
  return `${fitText(head, fontSize, maxWidth - textWidth(suffix, fontSize))}${suffix}`;
}

/**
 * Name and status of the header line. The first form of the status that leaves the name 8 characters is taken and
 * the name gets the room that is left.
 */
export function fitHeader(
  name: string,
  forms: readonly string[],
  nameSize: number,
  statusSize: number,
  room: number,
): { name: string; status: string; nameRoom: number } {
  const gap = 8;
  const chars = graphemes(name);
  const atLeast = (n: number) =>
    textWidth(chars.length > n ? `${chars.slice(0, n).join('')}…` : name, nameSize);
  const statusRoom = room - gap - atLeast(8);
  let status = forms.find((f) => textWidth(f, statusSize) <= statusRoom);
  if (status === undefined) {
    const shortest = forms[forms.length - 1]!;
    // a listed short form is kept whole and the name gives way; a single long text is cut
    status =
      forms.length > 1 && textWidth(shortest, statusSize) <= room - gap - atLeast(1)
        ? shortest
        : cutStatus(shortest, statusSize, statusRoom);
  }
  const nameRoom = room - gap - textWidth(status, statusSize);
  return { name: fitText(name, nameSize, nameRoom), status, nameRoom };
}
