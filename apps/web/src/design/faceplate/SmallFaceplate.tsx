import { memo, useId } from 'react';
import './faceplate.css';
import { ghostPath, isNarrow, litPath, placesOf } from './digits';
import { CELLS, PLACES, PLATE_COLOURS as C, type DigitGeometry } from './look';
import type { MeterFaceplateProps } from './MeterFaceplate';
import {
  displayName,
  fitName,
  formatRow,
  hoverText,
  isDead,
  minNameWidth,
  textWidth,
  type PlatePriority,
  type RowUnit,
} from './text';
import { SLD_SVG } from '@/design/icons/sldMarkup';
import { fmtNumber } from '@/shared/lib/format';

/**
 * The two small sizes of the meter faceplate, for a diagram of a large plant. The same plate as the large one, each
 * row on one line, drawn in its own pixels (1 unit = 1 px at 100 %), not scaled down from the large drawing.
 */
export type SmallPlateSize = 's' | 'm';

interface SmallSpec {
  width: number;
  height: number;
  radius: number;
  name: { size: number; y: number };
  badge: { cx: number; cy: number; r: number };
  lamp: { cx: number; cy: number; r: number };
  icon: number;
  teal: number;
  /** tops and heights of the three rows; the energy row is the taller one, for its two lines of text */
  rows: readonly [number, number, number];
  rowH: readonly [number, number, number];
  label: { x: number; w: number };
  panel: { x: number; w: number };
  /** font sizes: the row's letter (P and I, then E), its unit, "This shift" */
  letter: number;
  eLetter: number;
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
  narrow: DigitGeometry;
}

export const SMALL_PLATES: Record<SmallPlateSize, SmallSpec> = {
  m: {
    width: 156,
    height: 96,
    radius: 7,
    name: { size: 12, y: 14 },
    badge: { cx: 11, cy: 10, r: 6 },
    lamp: { cx: 147, cy: 10, r: 3.5 },
    icon: 12,
    teal: 18,
    rows: [21, 42, 63],
    rowH: [20, 20, 32],
    label: { x: 4, w: 68 },
    panel: { x: 74, w: 78 },
    letter: 13,
    eLetter: 12,
    unit: 10,
    shift: 9.5,
    letterX: 9,
    unitX: 23,
    shiftX: 9,
    base: 14.5,
    eBase: 13,
    shiftBase: 29.2,
    digits: { right: 149.5, w: 9, h: 16, t: 2, pitch: 12 },
    narrow: { right: 149.2, w: 6, h: 16, t: 1.5, pitch: 8.4 },
  },
  s: {
    width: 128,
    height: 80,
    radius: 6,
    name: { size: 11, y: 12 },
    badge: { cx: 9, cy: 8.5, r: 5.5 },
    lamp: { cx: 120.5, cy: 8.5, r: 3 },
    icon: 11,
    teal: 15,
    rows: [17, 35, 53],
    rowH: [17, 17, 26],
    label: { x: 3, w: 56 },
    panel: { x: 61, w: 64 },
    letter: 11,
    eLetter: 10,
    unit: 9,
    shift: 9,
    letterX: 6,
    unitX: 17,
    shiftX: 5,
    base: 12.5,
    eBase: 9.5,
    shiftBase: 24,
    digits: { right: 123.5, w: 7, h: 12, t: 1.8, pitch: 10 },
    narrow: { right: 123, w: 5, h: 12, t: 1.3, pitch: 7 },
  },
};

const ALARM_FRAME: Record<PlatePriority, string> = { high: C.red, medium: C.med, low: C.lo };
const ALARM_DIGITS: Record<PlatePriority, string> = { high: C.red, medium: C.amber, low: C.green };
const LETTER: Record<PlatePriority, string> = { high: 'H', medium: 'M', low: 'L' };
const ROWS = [
  { key: 'p', letter: 'P', unit: 'kW' },
  { key: 'i', letter: 'I', unit: 'A' },
  { key: 'e', letter: 'E', unit: 'kWh' },
] as const;

/** Places of a narrow row: six to nine. */
const PLACE_COUNTS = Array.from({ length: CELLS - PLACES + 1 }, (_, i) => PLACES + i);

const ghostName = (ghostId: string, size: SmallPlateSize, narrow: boolean, places: number) =>
  `${ghostId}-${size}-${narrow ? 'narrow-' : ''}${places}`;

/** The unlit segments of one small size, once per page, in the `<defs>` of the svg that draws the plates. */
export function SmallFaceplateDefs({ ghostId, size }: { ghostId: string; size: SmallPlateSize }) {
  const spec = SMALL_PLATES[size];
  const shapes = [
    { narrow: false, places: PLACES, geom: spec.digits },
    ...PLACE_COUNTS.map((places) => ({ narrow: true, places, geom: spec.narrow })),
  ];
  return (
    <>
      {shapes.map(({ narrow, places, geom }) => {
        const id = ghostName(ghostId, size, narrow, places);
        return <path key={id} id={id} d={ghostPath(geom, places)} fill={C.unlit} />;
      })}
    </>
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
    const f = formatRow(dead ? null : value[r.key], r.unit as RowUnit);
    const fill =
      f.text === '----'
        ? C.dashes
        : priority && alarmRow === r.key
          ? ALARM_DIGITS[priority]
          : C.green;
    return { ...r, ...f, fill };
  });
  const narrow = isNarrow(shown.map((r) => r.text));
  const geom = narrow ? s.narrow : s.digits;

  const nameX = priority ? s.badge.cx + s.badge.r + 3 : s.label.x + 3;
  const nameEnd = s.lamp.cx - s.lamp.r - 3;
  // the name keeps its room first: the icon only where eight characters still fit beside it
  const showIcon = !!props.icon && nameEnd - nameX - s.icon - 3 >= minNameWidth(name, s.name.size);
  const textX = showIcon ? nameX + s.icon + 3 : nameX;

  return (
    <g className="fp" data-testid="faceplate" data-state={state} data-size={size}>
      <title>{hoverText(props)}</title>
      {deviceId !== undefined && (
        <desc data-testid={`dg-kw-${deviceId}`}>
          {dead || props.kw === null || !Number.isFinite(props.kw)
            ? '—'
            : `${fmtNumber(props.kw, 1)} kW`}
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
        {showIcon && (
          <g
            data-part="icon"
            data-icon={props.icon}
            transform={`translate(${nameX} ${s.name.y - s.icon + 2})`}
            dangerouslySetInnerHTML={{
              __html: SLD_SVG[props.icon!]
                .replace('width="48" height="48"', `width="${s.icon}" height="${s.icon}"`)
                .replaceAll('#111', C.status),
            }}
          />
        )}
        <clipPath id={clipId}>
          <rect x={textX} y={0} width={Math.max(nameEnd - textX, 0)} height={s.teal} />
        </clipPath>
        <text
          data-part="name"
          x={textX}
          y={s.name.y}
          fontSize={s.name.size}
          fontWeight={600}
          fill={C.name}
          clipPath={`url(#${clipId})`}
        >
          {fitName(name, s.name.size, nameEnd - textX)}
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
          const base = y + (energy ? s.eBase : s.base);
          return (
            <g key={r.key}>
              <rect
                data-part="label-panel"
                x={s.label.x}
                y={y}
                width={s.label.w}
                height={h}
                rx={2}
                fill={C.labelPanel}
              />
              <rect
                data-part="digit-panel"
                x={s.panel.x}
                y={y}
                width={s.panel.w}
                height={h}
                rx={2}
                fill={C.digitPanel}
              />
              <use href={`#${ghostName(ghostId, size, narrow, placesOf(r.text))}`} y={top} />
              <path data-row={r.key} d={litPath(r.text, geom, top)} fill={r.fill} />
              <text
                x={s.letterX}
                y={base}
                fontSize={energy ? s.eLetter : s.letter}
                fontWeight={700}
                fill={C.label}
              >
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
