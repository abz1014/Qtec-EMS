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

function alarmText(a: PlateAlarm): string {
  const more = a.others && a.others > 0 ? ` +${a.others}` : '';
  if (a.ended) return `Ended, not acknowledged${more}`;
  const value = a.highCurrent?.value;
  const limit = a.highCurrent?.limit;
  const text =
    typeof value === 'number' &&
    typeof limit === 'number' &&
    Number.isFinite(value) &&
    Number.isFinite(limit) &&
    limit > 0
      ? `Overcurrent ${Math.round((value / limit) * 100)}%`
      : a.message;
  return `${text}${a.acknowledged ? ', seen' : ''}${more}`;
}

/** The exact status text of the plate. */
export function statusText({ state, since, now, screenStale, alarm }: StatusInput): string {
  if (state === 'off' || state === 'retired') return 'Retired';
  if (screenStale) return 'Screen not updating';
  if (state === 'never') return 'Never connected';
  if (state === 'lost') return since ? `Comm lost since ${fmtSince(since, now)}` : 'Comm lost';
  if (alarm) return alarmText(alarm);
  return state === 'late' ? 'Late reading' : 'Live';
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
}

/** The values as lines of the hover text; a meter without data has no values to tell. */
export function valueLines({ state, kw, amps, kwh, energyLabel }: PlateValues): string[] {
  if (isDead(state)) return [];
  return [
    `Power ${spoken(kw, 'kW')}`,
    `Current ${spoken(amps, 'A')}`,
    `Energy ${energyLabel.toLowerCase()} ${spoken(kwh, 'kWh')}`,
  ];
}

/** The one label of the clickable plate; everything drawn inside it is hidden from screen readers. */
export function ariaLabel(plate: PlateValues, action?: string): string {
  const { name, state, status, kw, amps, kwh, energyLabel } = plate;
  const values = isDead(state)
    ? ''
    : ` Power ${spoken(kw, 'kW')}, current ${spoken(amps, 'A')}, energy ${energyLabel.toLowerCase()} ${spoken(kwh, 'kWh')}.`;
  return `${name}: ${status}.${values}${action ? ` ${action}` : ''}`;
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

export function textWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const c of text) em += ADVANCE.get(c) ?? 700;
  return (em / 1000) * fontSize;
}

/** Cuts a text with an ellipsis so that it fits (by estimate; the plate also clips it). */
export function fitText(text: string, fontSize: number, maxWidth: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const chars = [...text];
  while (chars.length > 1 && textWidth(`${chars.join('')}…`, fontSize) > maxWidth) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** Name and status of the header line: the name gets the room that is left, at least 8 characters. */
export function fitHeader(
  name: string,
  status: string,
  nameSize: number,
  statusSize: number,
  room: number,
): { name: string; status: string; nameRoom: number } {
  const gap = 8;
  const short = [...name].length > 8 ? `${[...name].slice(0, 8).join('')}…` : name;
  const fittedStatus = fitText(status, statusSize, room - gap - textWidth(short, nameSize));
  const nameRoom = room - gap - textWidth(fittedStatus, statusSize);
  return { name: fitText(name, nameSize, nameRoom), status: fittedStatus, nameRoom };
}
