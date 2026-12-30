import { memo, useId } from 'react';
import './faceplate.css';
import { ghostPath, litPath, pointAt } from './digits';
import { CELLS, PLATE_COLOURS as C, type DigitGeometry } from './look';
import type { MeterFaceplateProps } from './MeterFaceplate';
import {
  displayName,
  fitName,
  formatRow,
  hoverText,
  isDead,
  textWidth,
  type PlatePriority,
  type PlateState,
  type RowUnit,
} from './text';
import { fmtNumber } from '@/shared/lib/format';

/**
 * The diagram sizes of the meter faceplate, in the look of the owner's one-line design: light label column, dark
 * digit panel with nine cells. Drawn in their own pixels (1 unit = 1 px at 100 %).
 */
export type SmallPlateSize = 's' | 'm' | 'l';

interface SmallSpec {
  width: number;
  height: number;
  radius: number;
  name: { size: number; x: number; y: number };
  badge: { cx: number; cy: number; r: number };
  lamp: { cx: number; cy: number; r: number };
  /** the short status word left of the lamp */
  word: { size: number; y: number };
  teal: number;
  /** tops and heights of the three rows; the energy row has two lines of text */
  rows: readonly [number, number, number];
  rowH: readonly [number, number, number];
  label: { x: number; w: number };
  panel: { x: number; w: number };
  /** font sizes: the row's letter, its unit, "This shift" */
  letter: number;
  unit: number;
  shift: number;
  letterX: number;
  unitX: number;
  shiftX: number;
  /**
   * Baselines in a row: P and I; then the two lines of the energy row. Saira's text boxes reach 1.14 em up and
   * 0.44 em down, and no two of them may overlap (the page's layout audit).
   */
  base: number;
  eBase: number;
  shiftBase: number;
  digits: DigitGeometry;
}

export const SMALL_PLATES: Record<SmallPlateSize, SmallSpec> = {
  l: {
    width: 207,
    height: 138,
    radius: 6.8,
    name: { size: 13, x: 9.4, y: 17.6 },
    badge: { cx: 12.5, cy: 14, r: 6 },
    lamp: { cx: 194.4, cy: 14.2, r: 2.8 },
    word: { size: 10, y: 17 },
    teal: 24.6,
    rows: [29.6, 62.8, 96],
    rowH: [32, 32, 32.6],
    label: { x: 6.4, w: 65.2 },
    panel: { x: 71.6, w: 129 },
    letter: 12,
    unit: 11,
    shift: 10,
    letterX: 14,
    unitX: 30.6,
    shiftX: 14,
    base: 21.2,
    eBase: 13.5,
    shiftBase: 29.4,
    digits: { right: 198.6, w: 10, h: 20, t: 1.8, pitch: 13.4 },
  },
  m: {
    width: 156,
    height: 96,
    radius: 7,
    name: { size: 12, x: 7, y: 14 },
    badge: { cx: 11, cy: 10, r: 6 },
    lamp: { cx: 147, cy: 10, r: 3.5 },
    word: { size: 9, y: 13.5 },
    teal: 18,
    rows: [21, 42, 63],
    rowH: [20, 20, 32],
    label: { x: 4, w: 62 },
    panel: { x: 66, w: 86 },
    letter: 12,
    unit: 10,
    shift: 9.5,
    letterX: 9,
    unitX: 23,
    shiftX: 9,
    base: 14.5,
    eBase: 13,
    shiftBase: 29.2,
    digits: { right: 151, w: 7, h: 14, t: 1.4, pitch: 9.4 },
  },
  s: {
    width: 128,
    height: 80,
    radius: 6,
    name: { size: 11, x: 6, y: 12 },
    badge: { cx: 9, cy: 8.5, r: 5.5 },
    lamp: { cx: 120.5, cy: 8.5, r: 3 },
    word: { size: 9, y: 11.5 },
    teal: 15,
    rows: [17, 35, 53],
    rowH: [17, 17, 26],
    label: { x: 3, w: 56 },
    panel: { x: 59, w: 66 },
    letter: 11,
    unit: 9,
    shift: 9,
    letterX: 6,
    unitX: 17,
    shiftX: 5,
    base: 11.3,
    eBase: 9.5,
    shiftBase: 24,
    digits: { right: 124, w: 5.2, h: 12, t: 1.3, pitch: 7 },
  },
};

/** The smallest a plate's name is written. */
const NAME_MIN = 9;

const ALARM_FRAME: Record<PlatePriority, string> = { high: C.red, medium: C.med, low: C.lo };
const ALARM_DIGITS: Record<PlatePriority, string> = { high: C.red, medium: C.amber, low: C.green };
const LETTER: Record<PlatePriority, string> = { high: 'H', medium: 'M', low: 'L' };
const ROWS = [
  { key: 'p', letter: 'P', unit: 'kW' },
  { key: 'i', letter: 'I', unit: 'A' },
  { key: 'e', letter: 'E', unit: 'kWh' },
] as const;

/** The one short word of the title; the full status is written outside the plate. */
function titleWord(state: PlateState, alarm: boolean): string {
  if (isDead(state)) return 'Offline';
  if (alarm) return 'Alarm';
  return state === 'late' ? 'Late' : 'Live';
}

const ghostName = (ghostId: string, size: SmallPlateSize) => `${ghostId}-${size}`;

/** The unlit segments of one size, once per page, in the `<defs>` of the svg that draws the plates. */
export function SmallFaceplateDefs({ ghostId, size }: { ghostId: string; size: SmallPlateSize }) {
  return (
    <path
      id={ghostName(ghostId, size)}
      d={ghostPath(SMALL_PLATES[size].digits, CELLS)}
      fill={C.unlit}
    />
  );
}

export type SmallFaceplateProps = Omit<MeterFaceplateProps, 'size' | 'statusInHeader'> & {
  size: SmallPlateSize;
};

/** The small plate as an svg group at 0,0; like MeterFaceplate it only draws, and the status is written outside. */
function Plate(props: SmallFaceplateProps) {
  const { state, priority, size, ghostId, energyLabel, deviceId } = props;
  const s = SMALL_PLATES[size];
  const name = displayName(props.name);
  const clipId = `fp-name-${useId().replaceAll(':', '')}`;
  const dead = isDead(state);
  const alarmRow = props.alarmEnded ? null : props.alarmRow;
  const lamp = dead
    ? C.lampOff
    : priority
      ? ALARM_FRAME[priority]
      : state === 'late'
        ? C.amber
        : C.green;
  const hollow = state === 'late';
  const value = { p: props.kw, i: props.amps, e: props.kwh };
  const shown = ROWS.map((r) => {
    const f = formatRow(dead ? null : value[r.key], r.unit as RowUnit, 2);
    const fill =
      f.text === '----'
        ? C.dashes
        : priority && alarmRow === r.key
          ? ALARM_DIGITS[priority]
          : C.green;
    return { ...r, ...f, fill };
  });
  const geom = s.digits;

  const nameX = priority ? s.badge.cx + s.badge.r + 3 : s.name.x;
  const word = titleWord(state, !!priority);
  const wordEnd = s.lamp.cx - s.lamp.r - 3;
  // the name takes the room left of the word
  const nameRoom = Math.max(wordEnd - textWidth(word, s.word.size) - 4 - nameX, 0);
  // a long name is written smaller, down to 9, before it is cut; bold is a little wider than the measured weights
  let nameFont = s.name.size;
  while (nameFont > NAME_MIN && textWidth(name, nameFont * 1.04) > nameRoom) nameFont -= 0.5;

  return (
    <g className="fp" data-testid="faceplate" data-state={state} data-size={size}>
      <title>{hoverText(props, 2)}</title>
      {deviceId !== undefined && (
        <desc data-testid={`dg-kw-${deviceId}`}>
          {dead || props.kw === null || !Number.isFinite(props.kw)
            ? '—'
            : `${fmtNumber(props.kw, 2)} kW`}
        </desc>
      )}
      <g aria-hidden="true">
        <rect
          data-part="frame"
          x={0.75}
          y={0.75}
          width={s.width - 1.5}
          height={s.height - 1.5}
          rx={s.radius}
          fill={C.case}
          stroke={priority ? ALARM_FRAME[priority] : C.frame}
          strokeWidth={priority ? 2 : 1.5}
        />
        <clipPath id={clipId}>
          <rect x={nameX} y={0} width={nameRoom} height={s.teal} />
        </clipPath>
        <text
          data-part="name"
          x={nameX}
          y={s.name.y}
          fontSize={nameFont}
          fontWeight={700}
          fill={C.name}
          clipPath={`url(#${clipId})`}
        >
          {fitName(name, nameFont * 1.04, nameRoom)}
        </text>
        {priority && (
          <g data-part="badge">
            <circle cx={s.badge.cx} cy={s.badge.cy} r={s.badge.r} fill={ALARM_FRAME[priority]} />
            <text
              x={s.badge.cx}
              y={s.badge.cy + 3.3}
              fontSize={9}
              fontWeight={700}
              textAnchor="middle"
              fill={C.badgeInk}
            >
              {LETTER[priority]}
            </text>
          </g>
        )}
        <text
          data-part="live"
          x={wordEnd}
          y={s.word.y}
          fontSize={s.word.size}
          fontWeight={600}
          textAnchor="end"
          fill={C.status}
        >
          {word}
        </text>
        <circle
          data-part="lamp"
          cx={s.lamp.cx}
          cy={s.lamp.cy}
          r={hollow ? s.lamp.r - 0.5 : s.lamp.r}
          fill={hollow ? 'none' : lamp}
          stroke={hollow ? lamp : undefined}
          strokeWidth={hollow ? 1.8 : undefined}
        />
        <rect x={s.label.x} y={s.teal} width={s.width - 2 * s.label.x} height={2} fill={C.teal} />
        {shown.map((r, i) => {
          const y = s.rows[i]!;
          const energy = r.key === 'e';
          const h = s.rowH[i]!;
          const top = y + (h - geom.h) / 2;
          // only the bottom corners of the plate's panels are round
          const rx = i === 2 ? 2.6 : 0.5;
          const base = y + (energy ? s.eBase : s.base);
          const point = pointAt(r.text, geom, top);
          return (
            <g key={r.key}>
              <rect
                data-part="label-panel"
                x={s.label.x}
                y={y}
                width={s.label.w}
                height={h}
                rx={rx}
                fill={C.labelPanel}
              />
              <rect
                data-part="digit-panel"
                x={s.panel.x}
                y={y}
                width={s.panel.w}
                height={h}
                rx={rx}
                fill={C.digitPanel}
              />
              <use href={`#${ghostName(ghostId, size)}`} y={top} />
              <path data-row={r.key} d={litPath(r.text, geom, top, size === 'l')} fill={r.fill} />
              {/* the decimal point, sized in screen pixels (faceplate.css). The two smaller plates draw only this
                  one; the large plate's own point is clear at 100 %, and this one is added to it below that */}
              {point && (
                <path
                  className={`fp-point fp-point-${size}`}
                  // not `h0`: a PDF paints nothing for a stroke of no length with a square cap
                  d={`M${point.x} ${point.y}h0.01`}
                  stroke={r.fill}
                />
              )}
              <text x={s.letterX} y={base} fontSize={s.letter} fontWeight={800} fill={C.label}>
                {r.letter}
              </text>
              <text
                data-unit={r.key}
                x={s.unitX}
                y={base}
                fontSize={s.unit}
                fontWeight={600}
                fill={C.unit}
              >
                {r.unit}
              </text>
              {energy && (
                <text
                  data-part="energy-label"
                  // "Shift, partial" starts further left, so that it ends inside its panel
                  x={Math.min(
                    s.shiftX,
                    s.label.x + s.label.w - 1 - textWidth(energyLabel, s.shift),
                  )}
                  y={y + s.shiftBase}
                  fontSize={s.shift}
                  fontWeight={600}
                  fill={C.unit}
                >
                  {energyLabel}
                </text>
              )}
            </g>
          );
        })}
      </g>
    </g>
  );
}

/** Memoised, as the large plate is. */
export const SmallFaceplate = memo(Plate);
