import { memo, useId } from 'react';
import './faceplate.css';
import { PLATE_COLOURS as C } from './look';
import type { SmallFaceplateProps } from './SmallFaceplate';
import {
  displayName,
  fitName,
  formatRow,
  hoverText,
  isDead,
  textWidth,
  type PlatePriority,
  type PlateState,
} from './text';
import {
  ADVANCE_700,
  KERN_700,
  NOTE_500,
  RIGHT_BEARING_700,
  UNIT_600,
  WORD_600,
} from './ownerWidths';
import { fmtNumber } from '@/shared/lib/format';

/**
 * The owner's one-line meter, exactly as his drawing has it (sld-handoff `Meter.tsx`, 2026-12-29). Every figure
 * below is in the drawing's own units, 1036 x 688 for three rows; one `scale` puts it on the diagram, 128 wide.
 * The name, status word, units, note and point are larger than the drawing's (OWNER_LARGER).
 * What the drawing does not show (alarm, late, long names, very large values) is as on the other plates.
 */

/** The drawing's numbers, unchanged. A test holds them, so that nobody changes one unnoticed. */
export const OWNER_DRAWING = {
  width: 1036,
  height: 688,
  frame: { x: 3, y: 3, w: 1030, h: 682, rx: 34, fill: '#29323a', stroke: '#12191d', sw: 6 },
  name: { x: 47, y: 88, size: 53, weight: 700, fill: '#ffffff' },
  word: { x: 944, y: 83, size: 32, weight: 600, fill: '#e8ecee' },
  lamp: { cx: 972, cy: 71, r: 14, live: '#5bf07a', late: '#f2b705', off: '#7d8994' },
  teal: { x: 32, y: 123, w: 971, h: 10, fill: '#16afa8' },
  labelPanel: { d: 'M32 148H358V643H45a13 13 0 0 1-13-13Z', fill: '#e8ecee' },
  digitPanel: { d: 'M358 148H1003V630a13 13 0 0 1-13 13H358Z', fill: '#0e1517' },
  row: { top: 148, pitch: 166, line: 'M32 -3H1003', lineStroke: '#29323a', lineWidth: 6 },
  letter: { x: 70, size: 60, weight: 800, fill: '#151c21' },
  unit: { x: 153, size: 48, weight: 600, fill: '#4a545c' },
  note: { x: 70, y: 138, size: 33, weight: 500, fill: '#3a444c' },
  /** baseline of a row's letter and unit: without and with a note under them */
  base: 106,
  noteBase: 88,
  cells: {
    count: 9,
    x: 395,
    pitch: 67,
    y: 32,
    stroke: 9,
    lit: '#5bf07a',
    unlit: '#182124',
    point: { cx: 58, cy: 95, r: 6 },
    segments: {
      a: 'M10 4H40',
      b: 'M46 10V44',
      c: 'M46 56V90',
      d: 'M10 96H40',
      e: 'M4 56V90',
      f: 'M4 10V44',
      g: 'M10 50H40',
    },
    digits: {
      '0': 'abcdef',
      '1': 'bc',
      '2': 'abged',
      '3': 'abgcd',
      '4': 'fgbc',
      '5': 'afgcd',
      '6': 'afgedc',
      '7': 'abc',
      '8': 'abcdefg',
      '9': 'abcdfg',
      '-': 'g',
      ' ': '',
    },
  },
} as const;

const D = OWNER_DRAWING;
const SCALE = 128 / D.width;

export const OWNER_METER = { width: 128, height: Math.round(D.height * SCALE) } as const;

/**
 * The owner's choice C (2026-12-30): the same drawing with only its name, status word, units and "This shift"
 * larger. Each takes the largest size its place allows, up to these. In the drawing's units.
 */
export const OWNER_LARGER = {
  /** the name and the status word grow by one factor */
  factor: 1.723,
  /** between the name and the status word */
  gap: 25.5,
  /** "Offline" gives way to a long name, down to the drawing's own size */
  wordMin: 32,
  /** units and the note end here, before the digit panel */
  right: 348,
  unit: 93.7,
  note: 64.8,
  /** baselines of the full-size name and status word; a smaller one keeps the middle of its capitals */
  nameY: 97,
  wordY: 90,
  /** "Shift, partial" goes down into the free space under the letter and unit; "This shift" is not written */
  partialY: 147,
  /**
   * The decimal point, as on a seven-segment display: `r` half its size, its lower edge level with the digits'.
   * The digits left of it, lit and unlit, move `shift` further left, so that there is dark on both its sides; on a
   * small drawing faceplate.css moves them further still (`--om-extra`).
   */
  point: { r: 7.5, shift: 21 },
} as const;

const byChar = (table: [number, string][]) =>
  new Map(table.flatMap(([w, chars]) => [...chars].map((c) => [c, w] as const)));
const ADVANCE = byChar(ADVANCE_700);
const BEARING = byChar(RIGHT_BEARING_700);
const KERN = new Map(
  KERN_700.flatMap(([by, pairs]) => pairs.match(/../g)!.map((pair) => [pair, by] as const)),
);
/** A letter the table does not have counts as wider than any in it, a picture wider still. */
const OTHER = 1000;
const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

/** From the start of a name to the right edge of its ink, per unit of font size. */
export function nameInk(name: string): number {
  let em = 0;
  let last = '';
  for (const c of name.normalize('NFD').replace(/\p{M}/gu, '')) {
    em += (ADVANCE.get(c) ?? (PICTURE.test(c) ? 1400 : OTHER)) + (KERN.get(last + c) ?? 0);
    last = c;
  }
  return (em - (BEARING.get(last) ?? 0)) / 1000;
}

/** The baseline that keeps the middle of the capitals where they are at the full size. */
const centred = (y: number, full: number, size: number) => y - (0.69 / 2) * (full - size);

/**
 * Name and status word. The name is whole at the largest size that fits, down to the drawing's own size; then it is
 * cut in the middle. "Offline" shrinks before the name does.
 */
function head(name: string, word: string, nameX: number) {
  const L = OWNER_LARGER;
  const ink = nameInk(name);
  const wordInk = WORD_600[word]! / 1000;
  const full = D.name.size * L.factor;
  const room = (wordSize: number) => D.word.x - wordInk * wordSize - L.gap - nameX;
  const wordFull = D.word.size * L.factor;
  let wordSize = wordFull;
  if (word === 'Offline' && ink * full > room(wordSize))
    wordSize = Math.max(
      L.wordMin,
      Math.min(wordSize, (D.word.x - L.gap - nameX - ink * full) / wordInk),
    );
  const nameRoom = room(wordSize);
  const size = Math.min(full, nameRoom / ink);
  const cut = size < D.name.size;
  const nameSize = cut ? D.name.size : size;
  return {
    wordSize,
    wordY: centred(L.wordY, wordFull, wordSize),
    nameRoom,
    nameSize,
    nameY: centred(L.nameY, full, nameSize),
    shown: cut ? cutName(name, nameRoom) : name,
  };
}

/** The size of a unit or of the note: the largest that ends before the digit panel. */
function labelSize(ink: number, x: number, most: number): number {
  return Math.min(most, (OWNER_LARGER.right - x) / (ink / 1000));
}

/** Alarm: the drawing has none. The plates' colours; a wider frame inside the same outline; a badge by the name. */
const ALARM_FRAME: Record<PlatePriority, string> = { high: C.red, medium: C.med, low: C.lo };
const ALARM_DIGITS: Record<PlatePriority, string> = {
  high: C.red,
  medium: C.amber,
  low: D.cells.lit,
};
const LETTER: Record<PlatePriority, string> = { high: 'H', medium: 'M', low: 'L' };
/** The badge is as large as the header holds with the name where it is: inside the frame, above the teal line. */
const ALARM = { frameWidth: 16, badge: { cx: 64, cy: 69.5, r: 46 }, letterSize: 72, nameX: 119 };

const ROWS = [
  { key: 'p', letter: 'P', unit: 'kW' },
  { key: 'i', letter: 'I', unit: 'A' },
  { key: 'e', letter: 'E', unit: 'kWh' },
] as const;

function stateWord(state: PlateState, alarm: boolean): string {
  if (isDead(state)) return 'Offline';
  if (alarm) return 'Alarm';
  return state === 'late' ? 'Late' : 'Live';
}

/** One segment of the drawing, moved to its cell. */
function moved(segment: string, dx: number, dy: number): string {
  const [, x, y, way, to] = /^M(\d+) (\d+)([HV])(\d+)$/.exec(segment)!;
  return `M${Number(x) + dx} ${Number(y) + dy}${way}${Number(to) + (way === 'H' ? dx : dy)}`;
}

const cellX = (i: number) => D.cells.x + D.cells.pitch * i;

/** The lower edge of a lit or unlit digit, from the top of its cells. */
const FOOT = 96 + D.cells.stroke / 2;

/** The nine unlit digits of one row, at y 0 of the row: left of the point (cell `at`), and the others. */
const ghosts = (at: number) => {
  const cells = Array.from({ length: D.cells.count }, (_, i) =>
    Object.values(D.cells.segments)
      .map((s) => moved(s, cellX(i) - (i <= at ? OWNER_LARGER.point.shift : 0), D.cells.y))
      .join(''),
  );
  return [cells.slice(0, at + 1).join(''), cells.slice(at + 1).join('')];
};
/** Drawn once each and repeated with `<use>`: without a point (-1), and with it after cell 0 to 7. */
const GHOSTS = Array.from({ length: D.cells.count }, (_, i) => ghosts(i - 1));
const ghostRef = (id: string, at: number) => (at < 0 ? id : `${id}-p${at}`);

/** The lit segments of one row and the places of its points, right-aligned in the nine cells. */
export function ownerDigits(text: string): {
  d: string;
  left: string;
  points: number[];
  at: number;
} {
  const cells: { c: string; dot: boolean }[] = [];
  for (const c of text) {
    if (c === '.' && cells.length) cells[cells.length - 1]!.dot = true;
    else cells.push({ c, dot: false });
  }
  const first = D.cells.count - cells.length;
  let d = '';
  let left = '';
  const points: number[] = [];
  const last = cells.findIndex((cell) => cell.dot);
  const at = last < 0 ? -1 : first + last;
  cells.forEach(({ c, dot }, i) => {
    const x = cellX(first + i) - (first + i <= at ? OWNER_LARGER.point.shift : 0);
    for (const s of (D.cells.digits as Record<string, string>)[c] ?? '') {
      const part = moved(D.cells.segments[s as keyof typeof D.cells.segments], x, D.cells.y);
      if (first + i <= at) left += part;
      else d += part;
    }
    // the middle of the widened gap
    if (dot) points.push(x + D.cells.point.cx + OWNER_LARGER.point.shift / 2);
  });
  return { d, left, points, at };
}

const CACHE_LIMIT = 4000;
const digitCache = new Map<string, ReturnType<typeof ownerDigits>>();
function cachedDigits(text: string) {
  let got = digitCache.get(text);
  if (!got) {
    if (digitCache.size >= CACHE_LIMIT) digitCache.clear();
    digitCache.set(text, (got = ownerDigits(text)));
  }
  return got;
}

/** Saira's bold is a little wider than the weights `textWidth` was measured in. */
const BOLD = 1.04;
const nameCache = new Map<string, string>();
/** The name at the drawing's size; one too long for its room is cut in the middle, as on the other plates. */
function cutName(name: string, room: number): string {
  const key = `${room}|${name}`;
  let cut = nameCache.get(key);
  if (cut === undefined) {
    if (nameCache.size >= CACHE_LIMIT) nameCache.clear();
    nameCache.set(key, (cut = fitName(name, D.name.size * BOLD, room)));
  }
  return cut;
}

/** The unlit segments, once per drawing, in the `<defs>`. */
export function OwnerMeterDefs({ ghostId }: { ghostId: string }) {
  return (
    <>
      {GHOSTS.map((parts, i) => (
        <g
          key={i}
          id={ghostRef(ghostId, i - 1)}
          fill="none"
          stroke={D.cells.unlit}
          strokeWidth={D.cells.stroke}
          strokeLinecap="round"
        >
          <path className="om-left" d={parts[0]} />
          <path d={parts[1]} />
        </g>
      ))}
    </>
  );
}

export type OwnerMeterProps = Omit<SmallFaceplateProps, 'size'>;

/** The meter as an svg group at 0,0, 128 x 85; it only draws, and the status is written outside. */
function Meter(props: OwnerMeterProps) {
  const { state, priority, ghostId, energyLabel, deviceId } = props;
  const clipId = `om-name-${useId().replaceAll(':', '')}`;
  const dead = isDead(state);
  const alarmRow = props.alarmEnded ? null : props.alarmRow;
  const value = { p: props.kw, i: props.amps, e: props.kwh };
  const word = stateWord(state, !!priority);
  const nameX = priority ? ALARM.nameX : D.name.x;
  const top = head(displayName(props.name), word, nameX);
  // a late reading is a hollow ring, as on the other plates, in the colour of the drawing's 'stale' lamp
  const hollow = state === 'late';
  const lamp = dead
    ? D.lamp.off
    : priority
      ? ALARM_FRAME[priority]
      : state === 'late'
        ? D.lamp.late
        : D.lamp.live;
  const sw = priority ? ALARM.frameWidth : D.frame.sw;
  // the frame's outer edge stays where it is when the stroke is wider
  const grow = (sw - D.frame.sw) / 2;
  const text = (
    part: { x: number; size: number; weight: number; fill: string },
    y: number,
    words: string,
    more: Record<string, string> = {},
  ) => (
    <text x={part.x} y={y} fontSize={part.size} fontWeight={part.weight} fill={part.fill} {...more}>
      {words}
    </text>
  );

  return (
    <g className="fp" data-testid="faceplate" data-state={state} data-size="owner">
      <title>{hoverText(props, 2)}</title>
      {deviceId !== undefined && (
        <desc data-testid={`dg-kw-${deviceId}`}>
          {dead || props.kw === null || !Number.isFinite(props.kw)
            ? '—'
            : `${fmtNumber(props.kw, 2)} kW`}
        </desc>
      )}
      <g aria-hidden="true" transform={`scale(${SCALE})`}>
        <rect
          data-part="frame"
          x={D.frame.x + grow}
          y={D.frame.y + grow}
          width={D.frame.w - 2 * grow}
          height={D.frame.h - 2 * grow}
          rx={D.frame.rx}
          fill={D.frame.fill}
          stroke={priority ? ALARM_FRAME[priority] : D.frame.stroke}
          strokeWidth={sw}
        />
        <clipPath id={clipId}>
          <rect x={nameX} y={0} width={Math.max(top.nameRoom, 0) + 8} height={D.teal.y} />
        </clipPath>
        {text({ ...D.name, x: nameX, size: top.nameSize }, top.nameY, top.shown, {
          'data-part': 'name',
          clipPath: `url(#${clipId})`,
        })}
        {priority && (
          <g data-part="badge">
            <circle {...ALARM.badge} fill={ALARM_FRAME[priority]} />
            <text
              x={ALARM.badge.cx}
              y={ALARM.badge.cy + ALARM.letterSize * 0.36}
              fontSize={ALARM.letterSize}
              fontWeight={700}
              textAnchor="middle"
              fill={C.badgeInk}
            >
              {LETTER[priority]}
            </text>
          </g>
        )}
        {text({ ...D.word, size: top.wordSize }, top.wordY, word, {
          'data-part': 'live',
          textAnchor: 'end',
        })}
        <circle
          data-part="lamp"
          cx={D.lamp.cx}
          cy={D.lamp.cy}
          r={hollow ? D.lamp.r - 3 : D.lamp.r}
          fill={hollow ? 'none' : lamp}
          stroke={hollow ? lamp : undefined}
          strokeWidth={hollow ? 7 : undefined}
        />
        <rect
          data-part="teal"
          x={D.teal.x}
          y={D.teal.y}
          width={D.teal.w}
          height={D.teal.h}
          fill={D.teal.fill}
        />
        <path data-part="label-panel" d={D.labelPanel.d} fill={D.labelPanel.fill} />
        <path data-part="digit-panel" d={D.digitPanel.d} fill={D.digitPanel.fill} />
        {ROWS.map((r, i) => {
          const f = formatRow(dead ? null : value[r.key], r.unit, 2);
          // a missing value is never written like a value: grey dashes, as on the other plates
          const colour = priority && alarmRow === r.key ? ALARM_DIGITS[priority] : D.cells.lit;
          const fill = f.text === '----' ? C.dashes : colour;
          const { d, left, points, at } = cachedDigits(f.text);
          // only the warning is written under the unit: a whole shift needs no words
          const note = r.key === 'e' && energyLabel !== 'This shift' ? energyLabel : null;
          const base = note ? D.noteBase : D.base;
          return (
            <g key={r.key} transform={`translate(0 ${D.row.top + i * D.row.pitch})`}>
              {i > 0 && (
                <path d={D.row.line} stroke={D.row.lineStroke} strokeWidth={D.row.lineWidth} />
              )}
              {/* the owner's swap: the letter has the large size, the unit the letter's small one, in brackets */}
              {text({ ...D.letter, size: OWNER_LARGER.unit }, base, r.letter)}
              {text(
                { ...D.unit, size: labelSize(UNIT_600[`(${f.unit})`]!, D.unit.x, D.letter.size) },
                base,
                `(${f.unit})`,
                { 'data-unit': r.key },
              )}
              {note &&
                text(
                  {
                    ...D.note,
                    size: labelSize(
                      // any other note would be measured by the plates' estimate
                      NOTE_500[note] ?? textWidth(note, 1100),
                      D.note.x,
                      OWNER_LARGER.note,
                    ),
                  },
                  OWNER_LARGER.partialY,
                  note,
                  { 'data-part': 'energy-label' },
                )}
              <use href={`#${ghostRef(ghostId, at)}`} />
              <path
                data-row={r.key}
                data-text={f.text}
                d={d}
                fill="none"
                stroke={fill}
                strokeWidth={D.cells.stroke}
                strokeLinecap="round"
              />
              <path
                className="om-left"
                data-part="left"
                d={left}
                fill="none"
                stroke={fill}
                strokeWidth={D.cells.stroke}
                strokeLinecap="round"
              />
              {points.map((cx) => (
                // on the digits' lower line; faceplate.css holds its least size and squares it below 128 px
                <g key={cx} transform={`translate(${cx} ${D.cells.y + D.cells.point.cy})`}>
                  <rect
                    className="om-point"
                    data-part="point"
                    x={-OWNER_LARGER.point.r}
                    y={FOOT - D.cells.point.cy - 2 * OWNER_LARGER.point.r}
                    width={2 * OWNER_LARGER.point.r}
                    height={2 * OWNER_LARGER.point.r}
                    rx={OWNER_LARGER.point.r}
                    fill={fill}
                  />
                </g>
              ))}
            </g>
          );
        })}
      </g>
    </g>
  );
}

/** Memoised: thirty meters are on a page and each second only the changed ones are drawn again. */
export const OwnerMeter = memo(Meter);
