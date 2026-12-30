import { fmtNumber } from '@/shared/lib/format';
import { fmtSince, SITE_TZ } from '@/shared/lib/time';
import { CELLS, STATUS_INK } from './look';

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
  priority: PlatePriority;
  /** the value the alarm is about, e.g. "i_avg" */
  tagKey?: string | null;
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
  // a percentage is said only above the limit, and only when it reads more than 100
  if (typeof value === 'number' && typeof limit === 'number' && limit > 0 && value > limit) {
    const rounded = Math.round((value / limit) * 100);
    if (Number.isFinite(rounded) && rounded > 100) {
      return [`Overcurrent ${rounded}%${suffix}`, `${rounded}%${suffix}`];
    }
  }
  return [`${a.message}${suffix}`];
}

const siteDate = new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ });
// format() throws on an invalid date; "Inva" is what the cut of "Invalid Date" gave.
const siteYear = (d: Date) => (Number.isNaN(d.getTime()) ? 'Inva' : siteDate.format(d).slice(0, 4));

function lostForms(since: string | null | undefined, now = new Date()): string[] {
  const at = since ? new Date(since) : null;
  if (!at || Number.isNaN(at.getTime())) return ['Comm lost'];
  const when = fmtSince(since, now);
  // today "13:47", an older day "28 Dec 13:47"
  const cut = when.lastIndexOf(' ');
  if (cut < 0) return [`Comm lost since ${when}`, `Comm lost ${when}`, 'Comm lost'];
  const year = siteYear(at) === siteYear(now) ? '' : ` ${siteYear(at)}`;
  const day = `${when.slice(0, cut)}${year}`;
  const full = `Comm lost since ${day} ${when.slice(cut + 1)}`;
  return [full, `Comm lost since ${day}`, `Comm lost ${day}`, 'Comm lost'];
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

/** The state the plate is drawn in: what the inputs say together, so that they cannot contradict each other. */
function plateState({ state, screenStale, alarm }: StatusInput): PlateState {
  if (state === 'off' || state === 'retired') return state;
  if (screenStale) return 'lost';
  if (state === 'never' || state === 'lost' || state === 'late') return state;
  return alarm ? 'alarm' : 'live';
}

/** Colour of the status outside the plate: the same meaning as the lamp and frame. */
export function statusColour(state: PlateState, priority?: PlatePriority): string {
  if (isDead(state)) return STATUS_INK.lost;
  return priority ? STATUS_INK[priority] : STATUS_INK.normal;
}

/**
 * Which alarm it is, for the hover text and the label. With data only when the status does not say it
 * ("Overcurrent 106%", "Ended, not acknowledged"); a meter without data says "Comm lost", so always.
 */
function alarmWords(a: PlateAlarm, dead: boolean): string | undefined {
  const form = alarmForms(a)[0]!;
  const said = !a.ended && form.startsWith(a.message);
  if (!dead) return said ? undefined : a.message || undefined;
  if (said) {
    // no message: no leading ", "
    const bare = a.message ? form : form.replace(/^,? */, '');
    return bare.charAt(0).toUpperCase() + bare.slice(1) || undefined;
  }
  // "Average current high, overcurrent 106%, seen +2"
  return a.message ? `${a.message}, ${form.charAt(0).toLowerCase()}${form.slice(1)}` : form;
}

/**
 * Everything the plate takes from the status, as simple values (the plate is memoised). `alarmText` names the
 * alarm where the status does not; the plate does not draw it.
 */
export function statusProps(input: StatusInput): {
  state: PlateState;
  status: string;
  statusShort: string;
  statusColour: string;
  priority: PlatePriority | undefined;
  alarmRow: PlateRow;
  alarmText: string | undefined;
  alarmEnded: boolean;
} {
  const [status, ...shorter] = statusForms(input);
  const state = plateState(input);
  const alarm = state === 'off' || state === 'retired' ? undefined : input.alarm;
  return {
    state,
    status,
    statusShort: shorter.join('\n'),
    statusColour: statusColour(state, alarm?.priority),
    priority: alarm?.priority,
    alarmRow: alarm && !alarm.ended ? alarmRowOf(alarm.tagKey) : null,
    alarmText: alarm && alarmWords(alarm, isDead(state)),
    alarmEnded: alarm?.ended === true,
  };
}

/** The average and phase currents. Unbalance, neutral and load percentage are not the current shown in the row. */
const CURRENT_TAGS = new Set(['i_avg', 'i_a', 'i_b', 'i_c']);

/** Which row an alarm on this tag colours; other tags colour no row. */
export function alarmRowOf(tagKey: string | null | undefined): PlateRow {
  if (tagKey && CURRENT_TAGS.has(tagKey)) return 'i';
  if (tagKey?.startsWith('p_')) return 'p';
  return null;
}

const MEGA: Record<RowUnit, string> = { kW: 'MW', A: 'kA', kWh: 'MWh' };

/** Cells a text takes: the dot shares one, the minus sign has its own. */
const cellsOf = (text: string) => text.replace('.', '').length;

/**
 * One value row: digits (no thousands comma) and unit. One decimal (owner, 2026-12-29); the diagram plate asks for
 * two. A value too long for the nine cells loses decimals one by one, then is shown in MW, kA or MWh. A digit is
 * never cut; a missing value is `----`.
 */
export function formatRow(
  value: number | null,
  unit: RowUnit,
  most = 1,
): { text: string; unit: string } {
  if (value === null || !Number.isFinite(value)) return { text: DASHES, unit };
  const plain = (v: number, decimals: number) => fmtNumber(v, decimals).replaceAll(',', '');
  for (const [v, u] of [
    [value, unit],
    [value / 1000, MEGA[unit]],
  ] as const) {
    for (let decimals = most; decimals >= 0; decimals--) {
      const text = plain(v, decimals);
      if (cellsOf(text) <= CELLS) return { text, unit: u };
    }
  }
  return { text: DASHES, unit };
}

/** A value as words, with the thousands comma, for the hover text and screen readers. */
function spoken(value: number | null, unit: RowUnit, decimals: number): string {
  return value === null || !Number.isFinite(value)
    ? 'no value'
    : `${fmtNumber(value, decimals)} ${unit}`;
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
  /** which alarm it is, when the status does not say it */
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

/** "this shift 2,884.2 kWh, partial": the plate's "Shift, partial" in words that read as a sentence. */
function energyWords({ energyLabel, kwh }: PlateValues, decimals: number): string {
  const partial = energyLabel === 'Shift, partial';
  const when = partial ? 'this shift' : energyLabel.toLowerCase();
  const known = kwh !== null && Number.isFinite(kwh);
  return `${when} ${spoken(kwh, 'kWh', decimals)}${partial && known ? ', partial' : ''}`;
}

/** The values as lines of the hover text; a meter without data has no values to tell. */
function valueLines(plate: PlateValues, decimals: number): string[] {
  const { state, kw, amps } = plate;
  if (isDead(state)) return [];
  return [
    `Power ${spoken(kw, 'kW', decimals)}`,
    `Current ${spoken(amps, 'A', decimals)}`,
    `Energy ${energyWords(plate, decimals)}`,
  ];
}

/** A late meter whose status tells of an alarm is still said to be late. */
function lateLine({ state, status }: PlateValues): string | null {
  return state === 'late' && !status.startsWith('Late') ? 'Late reading' : null;
}

/**
 * The whole hover text: nothing that is shortened on the plate is shortened here. `decimals` as the plate shows them.
 */
export function hoverText(plate: PlateValues, decimals = 1): string {
  return [
    displayName(plate.name),
    plate.status,
    lateLine(plate),
    alarmLine(plate),
    ...valueLines(plate, decimals),
    plate.notes,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The one label of the clickable plate; everything drawn inside it is hidden from screen readers. */
export function ariaLabel(plate: PlateValues, action?: string, decimals = 1): string {
  const { name, state, status, kw, amps, notes } = plate;
  const alarm = alarmLine(plate);
  const values = isDead(state)
    ? null
    : `Power ${spoken(kw, 'kW', decimals)}, current ${spoken(amps, 'A', decimals)}, energy ${energyWords(plate, decimals)}`;
  const sentences = [
    `${displayName(name)}: ${status}`,
    lateLine(plate),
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

/**
 * The status written outside the plate is in 'Segoe UI', Arial, sans-serif at weight 600: per character the larger
 * of the two (Arial is bold there), measured in Chromium, rounded up.
 */
const OUTSIDE_ADVANCES: [number, string][] = [
  [260, "'"],
  [280, ' ,.ijl|'],
  [300, 'I'],
  [340, '!():;[]`'],
  [350, 'f'],
  [370, 't'],
  [390, 'r{}'],
  [410, '-\\'],
  [420, '/'],
  [440, '*'],
  [480, '"'],
  [500, 'z'],
  [560, '$012356789J_aceksvxy'],
  [580, '4'],
  [600, '#'],
  [620, '?FLTZbdghnopqu'],
  [670, 'EPSVXY'],
  [700, '+<=>^~'],
  [730, '&ABCDKRU'],
  [740, 'H'],
  [770, 'N'],
  [780, 'GOQw'],
  [890, '%m'],
  [930, 'M'],
  [970, 'W'],
  [980, '@'],
  [1000, '…'],
];
const byChar = (table: [number, string][]) =>
  new Map(table.flatMap(([w, chars]) => [...chars].map((c) => [c, w] as const)));
const OUTSIDE_ADVANCE = byChar(OUTSIDE_ADVANCES);
const ADVANCE = byChar(ADVANCES);

const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const ARABIC = /\p{Script=Arabic}/u;
/** Arabic letters joined to words measure 380 to 680 in the fonts a browser falls back to. */
const ARABIC_ADVANCE = 600;
const CLUSTER = /\p{RI}{2}|.(?:\p{M}|\p{Emoji_Modifier}|\u200D.)*/gsu;
let segmenter: Intl.Segmenter | undefined;

/** A text as the characters a reader sees: an emoji of several code points is one. */
function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter !== 'function') return text.match(CLUSTER) ?? [];
  segmenter ??= new Intl.Segmenter();
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

function advanceOf(g: string, table: Map<string, number>): number {
  if (PICTURE.test(g)) return 1400;
  const base = g.normalize('NFD')[0]!;
  return table.get(base) ?? (ARABIC.test(base) ? ARABIC_ADVANCE : 1000);
}

function widthIn(table: Map<string, number>, text: string, fontSize: number): number {
  let em = 0;
  for (const g of graphemes(text)) {
    em += advanceOf(g, table);
  }
  return (em / 1000) * fontSize;
}

/**
 * Width by estimate, in the plate's Saira. A character that was not measured counts as wide, so that the text is
 * never too long.
 */
export function textWidth(text: string, fontSize: number): number {
  return widthIn(ADVANCE, text, fontSize);
}

/** The same for the status outside the plate. */
export function outsideWidth(text: string, fontSize: number): number {
  return widthIn(OUTSIDE_ADVANCE, text, fontSize);
}

/**
 * Cuts a text so that it fits and ends it with "…". A word with a digit in it (a time, a date, a number, a
 * percentage) is kept whole or left out.
 */
export function fitText(
  text: string,
  fontSize: number,
  maxWidth: number,
  widthOf = textWidth,
): string {
  if (widthOf(text, fontSize) <= maxWidth) return text;
  const chars = graphemes(text);
  for (let n = chars.length - 1; n > 0; n--) {
    const head = chars.slice(0, n).join('');
    const rest = chars.slice(n).join('');
    const word = (/\S*$/.exec(head)?.[0] ?? '') + (/^\S*/.exec(rest)?.[0] ?? '');
    if (/\S$/.test(head) && /^\S/.test(rest) && /\d/.test(word)) continue;
    const cut = `${head.replace(/[\s,;:.…]+$/, '')}…`;
    if (widthOf(cut, fontSize) <= maxWidth) return cut;
  }
  return '…';
}

/**
 * The status for a place outside the plate, measured in the font written there: the first form that fits, else the
 * shortest one cut. The cut may fall inside a word, never inside a word with a digit in it.
 */
export function fitStatus(
  status: string,
  statusShort: string | undefined,
  fontSize: number,
  maxWidth: number,
): string {
  const forms = [status, ...(statusShort ? statusShort.split('\n') : [])];
  return (
    forms.find((f) => outsideWidth(f, fontSize) <= maxWidth) ??
    cutStatus(forms[forms.length - 1]!, fontSize, maxWidth, outsideWidth)
  );
}

/** The room a name of this size needs for its 8 characters. */
export function minNameWidth(name: string, fontSize: number): number {
  const chars = graphemes(name);
  return textWidth(chars.length > 8 ? middle(chars, 8) : name, fontSize);
}

/** A space, dot or "…": none of them may stand beside the "…" of a cut name. */
const BESIDE_CUT = /^[\s.…]/u;

/**
 * The first and last characters of a name with "…" between them; about `kept` characters in all. When nothing
 * would be left out, the name itself.
 */
function middle(chars: string[], kept: number): string {
  const tail = Math.max(1, Math.floor(kept * 0.4));
  const solid = (i: number) => !BESIDE_CUT.test(chars[i]!);
  let end = kept - tail;
  let start = chars.length - tail;
  while (end > 0 && !solid(end - 1)) end--;
  while (start < chars.length && !solid(start)) start++;
  // the name's own start and end stay, also when they are dots: take more of them
  if (end === 0) end = chars.findIndex((_, i) => solid(i)) + 1;
  if (start === chars.length) {
    start = chars.length - 1;
    while (start > 0 && !solid(start)) start--;
  }
  if (start <= end) return chars.join('');
  return `${chars.slice(0, end).join('')}…${chars.slice(start).join('')}`;
}

/**
 * Cuts a name in the middle: the end of a name ("-A", "no. 12") tells meters apart. At least its first and last
 * character stay, so a name is never only "…" (the plate clips what is still too wide).
 */
export function fitName(name: string, fontSize: number, maxWidth: number): string {
  if (textWidth(name, fontSize) <= maxWidth) return name;
  const chars = graphemes(name);
  if (chars.length <= 2) return name;
  for (let kept = chars.length - 1; kept > 2; kept--) {
    const cut = middle(chars, kept);
    if (textWidth(cut, fontSize) <= maxWidth) return cut;
  }
  return middle(chars, 2);
}

/** A status without listed short forms: the alarm's own text is cut, ", seen" and "+2" stay. */
function cutStatus(
  status: string,
  fontSize: number,
  maxWidth: number,
  widthOf = textWidth,
): string {
  const suffix = /(, seen)?( \+\d+)?$/.exec(status)![0];
  const head = status.slice(0, status.length - suffix.length);
  if (widthOf(status, fontSize) <= maxWidth) return status;
  return `${fitText(head, fontSize, maxWidth - widthOf(suffix, fontSize), widthOf)}${suffix}`;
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
  const atLeast = (n: number) => textWidth(chars.length > n ? middle(chars, n) : name, nameSize);
  const statusRoom = room - gap - minNameWidth(name, nameSize);
  let status = forms.find((f) => textWidth(f, statusSize) <= statusRoom);
  if (status === undefined) {
    const shortest = forms[forms.length - 1]!;
    // a listed short form is kept whole and the name gives way; a single long text is cut
    status =
      forms.length > 1 && textWidth(shortest, statusSize) <= room - gap - atLeast(2)
        ? shortest
        : cutStatus(shortest, statusSize, statusRoom);
  }
  const nameRoom = room - gap - textWidth(status, statusSize);
  return { name: fitName(name, nameSize, nameRoom), status, nameRoom };
}
