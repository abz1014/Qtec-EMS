import { memo, useId } from 'react';
import './faceplate.css';
import { ghostPath, isNarrow, litPath, placesOf } from './digits';
import {
  CELLS,
  COMPACT_DIGITS,
  COMPACT_ROW,
  FULL_DIGITS,
  NARROW_COMPACT_DIGITS,
  NARROW_FULL_DIGITS,
  PLACES,
  PLATE_BOX,
  PLATE_COLOURS,
  ROW,
} from './look';
import { SLD_SVG, type SldName } from '@/design/icons/sldMarkup';
import {
  ariaLabel,
  displayName,
  fitHeader,
  fitName,
  formatRow,
  hoverText,
  isDead,
  minNameWidth,
  textWidth,
  type PlatePriority,
  type PlateRow,
  type PlateSize,
  type PlateState,
  type RowUnit,
} from './text';
import { fmtNumber } from '@/shared/lib/format';

export { PLATE_BOX, PLATE_COLOURS };

export interface MeterFaceplateProps {
  name: string;
  state: PlateState;
  /** exact text; spread statusProps() for this and the next three */
  status: string;
  /** shorter forms of the status, one per line, longest first */
  statusShort?: string;
  /** which alarm it is, for hover text and label, when the status does not say it */
  alarmText?: string;
  /** an alarm that has ended colours no digits */
  alarmEnded?: boolean;
  /** a counted alarm: state 'alarm', or together with a meter that has no data */
  priority?: PlatePriority;
  /** the row whose digits turn to the alarm colour (high and medium alarms) */
  alarmRow?: PlateRow;
  kw: number | null;
  amps: number | null;
  kwh: number | null;
  /** "This shift" or "Shift, partial" */
  energyLabel: string;
  size: PlateSize;
  /** id of the shared unlit-digit shape, see FaceplateDefs */
  ghostId: string;
  /** more lines of the hover text, one per line ("Current: bad value", "1 alarm shelved") */
  notes?: string;
  /** adds `<desc data-testid="dg-kw-<id>">` with the power as text */
  deviceId?: number | string;
  /** load icon left of the name; left out when the name would lose its room to it */
  icon?: SldName;
  /** writes the status in the header (single meter page); without it the diagram writes it outside */
  statusInHeader?: boolean;
}

const C = PLATE_COLOURS;

const ALARM_FRAME: Record<PlatePriority, string> = { high: C.red, medium: C.med, low: C.lo };
/** A low alarm leaves the digits green. */
const ALARM_DIGITS: Record<PlatePriority, string> = { high: C.red, medium: C.amber, low: C.green };
const LETTER: Record<PlatePriority, string> = { high: 'H', medium: 'M', low: 'L' };

/** The diagram size is the design scaled to 240 wide, with larger small text (given here in design units). */
const DIAGRAM_SCALE = 0.6;
const SIZES = {
  full: { name: 22, status: 14, label: 25, unit: 19, shift: 14 },
  diagram: {
    name: 14.5 / DIAGRAM_SCALE,
    status: 11 / DIAGRAM_SCALE,
    label: 15 / DIAGRAM_SCALE,
    unit: 12 / DIAGRAM_SCALE,
    shift: 11 / DIAGRAM_SCALE,
  },
};

const rowY = (index: number) => ROW.first + index * (ROW.height + ROW.gap);
/** the third row has "This shift" under its label, so its label sits higher */
const ROWS = (
  [
    { key: 'p', letter: 'P', unit: 'kW', label: 40 },
    { key: 'i', letter: 'I', unit: 'A', label: 40 },
    { key: 'e', letter: 'E', unit: 'kWh', label: 33 },
  ] as const
).map((r, i) => ({
  ...r,
  y: rowY(i),
  top: rowY(i) + ROW.digitInset,
  labelY: rowY(i) + r.label,
  unitY: rowY(i) + r.label - 1,
}));

/** A late reading is a ring, not a full lamp: seen without colour. */
function Lamp({
  cx,
  cy,
  colour,
  hollow,
}: {
  cx: number;
  cy: number;
  colour: string;
  hollow: boolean;
}) {
  return (
    <circle
      data-part="lamp"
      cx={cx}
      cy={cy}
      r={hollow ? 4.5 : 5}
      fill={hollow ? 'none' : colour}
      stroke={hollow ? colour : undefined}
      strokeWidth={hollow ? 2.5 : undefined}
    />
  );
}

/** Places a narrow plate's row can have, six to nine. */
const PLACE_COUNTS = Array.from({ length: CELLS - PLACES + 1 }, (_, i) => PLACES + i);

const ghostName = (ghostId: string, compact: boolean, narrow: boolean, places: number) =>
  `${ghostId}-${compact ? 'compact-' : ''}${narrow ? 'narrow-' : ''}${places}`;

/**
 * Every unlit shape a plate can point at: a wide plate has six places. A narrow plate has six to nine, on the
 * compact plate (one row) seven to nine.
 */
const SHAPES = [false, true].flatMap((compact) => [
  { compact, narrow: false, places: PLACES, geom: compact ? COMPACT_DIGITS : FULL_DIGITS },
  ...PLACE_COUNTS.filter((n) => !compact || n > PLACES).map((places) => ({
    compact,
    narrow: true,
    places,
    geom: compact ? NARROW_COMPACT_DIGITS : NARROW_FULL_DIGITS,
  })),
]);

/** The unlit segments, once per page: put it in the `<defs>` of the svg that draws the plates. */
export function FaceplateDefs({ ghostId }: { ghostId: string }) {
  return (
    <>
      {SHAPES.map(({ compact, narrow, places, geom }) => {
        const id = ghostName(ghostId, compact, narrow, places);
        return <path key={id} id={id} d={ghostPath(geom, places)} fill={C.unlit} />;
      })}
    </>
  );
}

function Badge({
  priority,
  cx,
  cy,
  r,
  fontSize,
}: {
  priority: PlatePriority;
  cx: number;
  cy: number;
  r: number;
  fontSize: number;
}) {
  return (
    <g data-part="badge">
      <circle cx={cx} cy={cy} r={r} fill={ALARM_FRAME[priority]} />
      <text
        x={cx}
        y={cy + fontSize * 0.36}
        fontSize={fontSize}
        fontWeight={700}
        textAnchor="middle"
        fill={C.badgeInk}
      >
        {LETTER[priority]}
      </text>
    </g>
  );
}

/**
 * The meter faceplate (owner's design, direction A) as an svg group at 0,0. It only draws: no requests, no router,
 * no store. Everything inside is hidden from screen readers; the clickable parent carries `ariaLabel()`.
 */
function Plate(props: MeterFaceplateProps) {
  const { state, status, priority, size, ghostId, energyLabel, deviceId } = props;
  const name = displayName(props.name);
  const alarmRow = props.alarmEnded ? null : props.alarmRow;
  const forms = [status, ...(props.statusShort ? props.statusShort.split('\n') : [])];
  const clipId = `fp-name-${useId().replaceAll(':', '')}`;
  const dead = isDead(state);
  const frame = priority ? ALARM_FRAME[priority] : C.frame;
  const lamp = dead
    ? C.lampOff
    : priority
      ? ALARM_FRAME[priority]
      : state === 'late'
        ? C.amber
        : C.green;
  const value = { p: props.kw, i: props.amps, e: props.kwh };
  const row = (key: 'p' | 'i' | 'e', unit: RowUnit) => {
    const shown = formatRow(dead ? null : value[key], unit);
    const fill =
      shown.text === '----'
        ? C.dashes
        : priority && alarmRow === key
          ? ALARM_DIGITS[priority]
          : C.green;
    return { ...shown, fill };
  };
  const compact = size === 'compact';
  const f = SIZES[size === 'full' ? 'full' : 'diagram'];
  const nameSize = compact ? 20 : f.name;
  const nameX = compact ? (priority ? 36 : 12) : priority ? 48 : 20;
  // the name ends before the lamp
  const nameEnd = compact ? 214 : 362;
  const place = (x: number) =>
    props.statusInHeader && !compact
      ? fitHeader(name, forms, nameSize, f.status, nameEnd - x)
      : { name: fitName(name, nameSize, nameEnd - x), status: '', nameRoom: nameEnd - x };
  const iconSize = compact ? 18 : 28;
  const iconRoom = iconSize + (compact ? 6 : 12);
  const plain = place(nameX);
  const beside = props.icon ? place(nameX + iconRoom) : null;
  // the name keeps its room first
  const showIcon =
    beside !== null &&
    beside.status === plain.status &&
    beside.nameRoom >= minNameWidth(name, nameSize);
  const header = showIcon ? beside : plain;
  const textX = showIcon ? nameX + iconRoom : nameX;
  const icon = showIcon && (
    <g
      data-part="icon"
      data-icon={props.icon}
      transform={`translate(${nameX} ${compact ? 12 : 11})`}
      // the symbols are trusted constants, drawn black: here in the colour of the header text
      dangerouslySetInnerHTML={{
        __html: SLD_SVG[props.icon!]
          .replace('width="48" height="48"', `width="${iconSize}" height="${iconSize}"`)
          .replaceAll('#111', C.status),
      }}
    />
  );
  const nameText = (y: number) => (
    <>
      <clipPath id={clipId}>
        <rect x={textX} y={0} width={Math.max(header.nameRoom, 0)} height={y + 14} />
      </clipPath>
      <text
        data-part="name"
        x={textX}
        y={y}
        fontSize={nameSize}
        fontWeight={600}
        fill={C.name}
        clipPath={`url(#${clipId})`}
      >
        {header.name}
      </text>
    </>
  );

  let body;
  if (compact) {
    const p = row('p', 'kW');
    // only the drawn row counts
    const narrow = isNarrow([p.text]);
    const geom = narrow ? NARROW_COMPACT_DIGITS : COMPACT_DIGITS;
    body = (
      <>
        <rect
          data-part="frame"
          x={1}
          y={1}
          width={238}
          height={160}
          rx={10}
          fill={C.case}
          stroke={frame}
          strokeWidth={2}
        />
        <rect
          x={3.5}
          y={3.5}
          width={233}
          height={155}
          rx={8}
          fill="none"
          stroke={C.rim}
          strokeWidth={1}
        />
        {icon}
        {nameText(28)}
        {priority && <Badge priority={priority} cx={21} cy={20} r={10} fontSize={15} />}
        <Lamp cx={225} cy={20} colour={lamp} hollow={state === 'late'} />
        <rect x={10} y={40} width={220} height={3} fill={C.teal} />
        <text data-part="label" x={14} y={72} fontSize={18} fontWeight={600} fill={C.status}>
          {`P ${p.unit}`}
        </text>
        <rect
          data-part="digit-panel"
          x={10}
          y={COMPACT_ROW.panelY}
          width={220}
          height={COMPACT_ROW.height}
          rx={5}
          fill={C.digitPanel}
        />
        <use
          href={`#${ghostName(ghostId, true, narrow, placesOf(p.text))}`}
          y={COMPACT_ROW.digitTop}
        />
        <path data-row="p" d={litPath(p.text, geom, COMPACT_ROW.digitTop)} fill={p.fill} />
      </>
    );
  } else {
    const shownRows = ROWS.map((r) => ({ ...r, shown: row(r.key, r.unit) }));
    // one size for the three rows
    const narrow = isNarrow(shownRows.map((r) => r.shown.text));
    const geom = narrow ? NARROW_FULL_DIGITS : FULL_DIGITS;
    body = (
      <>
        <rect
          data-part="frame"
          x={1}
          y={1}
          width={398}
          height={268}
          rx={16}
          fill={C.case}
          stroke={frame}
          strokeWidth={2}
        />
        <rect
          x={3.5}
          y={3.5}
          width={393}
          height={263}
          rx={13.5}
          fill="none"
          stroke={C.rim}
          strokeWidth={1}
        />
        {icon}
        {nameText(34)}
        {props.statusInHeader && (
          <text
            data-part="status"
            x={362}
            y={33}
            fontSize={f.status}
            fontWeight={500}
            textAnchor="end"
            fill={C.status}
          >
            {header.status}
          </text>
        )}
        {priority && <Badge priority={priority} cx={31} cy={26} r={11} fontSize={17} />}
        <Lamp cx={374} cy={28} colour={lamp} hollow={state === 'late'} />
        <rect x={14} y={48} width={372} height={3} fill={C.teal} />
        {ROWS.map((r) => (
          <g key={r.key}>
            <rect
              data-part="label-panel"
              x={14}
              y={r.y}
              width={116}
              height={ROW.height}
              rx={4}
              fill={C.labelPanel}
            />
            <rect
              data-part="digit-panel"
              x={132}
              y={r.y}
              width={254}
              height={ROW.height}
              rx={4}
              fill={C.digitPanel}
            />
          </g>
        ))}
        {shownRows.map((r) => {
          const { shown } = r;
          return (
            <g key={r.key}>
              <use href={`#${ghostName(ghostId, false, narrow, placesOf(shown.text))}`} y={r.top} />
              <path data-row={r.key} d={litPath(shown.text, geom, r.top)} fill={shown.fill} />
              <text x={28} y={r.labelY} fontSize={f.label} fontWeight={700} fill={C.label}>
                {r.letter}
              </text>
              <text
                data-unit={r.key}
                x={56}
                y={r.unitY}
                fontSize={f.unit}
                fontWeight={600}
                fill={C.unit}
              >
                {shown.unit}
              </text>
            </g>
          );
        })}
        <text
          data-part="energy-label"
          // "Shift, partial" starts further left, so that it ends inside its panel
          x={Math.min(28, 127 - textWidth(energyLabel, f.shift))}
          y={238}
          fontSize={f.shift}
          fontWeight={500}
          fill={C.unit}
        >
          {energyLabel}
        </text>
      </>
    );
  }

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
      <g aria-hidden="true" transform={size === 'diagram' ? `scale(${DIAGRAM_SCALE})` : undefined}>
        {body}
      </g>
    </g>
  );
}

/** Memoised: give it simple values only, so that a plant redraws just the plates that changed. */
export const MeterFaceplate = memo(Plate);

/** One plate in its own `<svg>`, for normal pages. */
export function MeterFaceplateSvg({
  width,
  action,
  ...props
}: Omit<MeterFaceplateProps, 'ghostId'> & {
  /** width on the page; the height follows */
  width?: number | string;
  /** e.g. "Open device page", when the plate is inside a link */
  action?: string;
}) {
  const ghostId = `fp-ghost-${useId().replaceAll(':', '')}`;
  const box = PLATE_BOX[props.size];
  return (
    <svg
      viewBox={`0 0 ${box.width} ${box.height}`}
      width={width ?? box.width}
      role="img"
      aria-label={ariaLabel(props, action)}
    >
      <defs>
        <FaceplateDefs ghostId={ghostId} />
      </defs>
      <MeterFaceplate {...props} ghostId={ghostId} />
    </svg>
  );
}
